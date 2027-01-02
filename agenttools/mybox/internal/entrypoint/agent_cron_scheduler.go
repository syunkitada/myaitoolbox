package entrypoint

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/robfig/cron/v3"
	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/agentcron"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/config"
)

const agentCronPollInterval = time.Second
const agentCronArchiveRetryInterval = time.Minute

type agentCronScheduler struct {
	server *Server

	mu         sync.Mutex
	started    bool
	cancel     context.CancelFunc
	done       chan struct{}
	lastTick   map[string]time.Time
	locks      map[string]func()
	lockWarn   map[string]bool
	activeRuns map[agentCronRunKey]struct{}
}

type agentCronRunKey struct {
	project string
	name    string
	id      string
}

func newAgentCronScheduler(server *Server) *agentCronScheduler {
	return &agentCronScheduler{
		server:     server,
		lastTick:   make(map[string]time.Time),
		locks:      make(map[string]func()),
		lockWarn:   make(map[string]bool),
		activeRuns: make(map[agentCronRunKey]struct{}),
	}
}

func (s *agentCronScheduler) Start(ctx context.Context) {
	s.mu.Lock()
	if s.started {
		s.mu.Unlock()
		return
	}
	s.started = true
	workerCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	s.cancel = cancel
	s.done = done
	s.mu.Unlock()
	go func() {
		defer close(done)
		s.run(workerCtx)
	}()
}

func (s *agentCronScheduler) Stop() {
	s.mu.Lock()
	cancel := s.cancel
	done := s.done
	s.cancel = nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if done != nil {
		<-done
	}
}

func (s *agentCronScheduler) run(ctx context.Context) {
	ticker := time.NewTicker(agentCronPollInterval)
	defer ticker.Stop()
	defer s.releaseLocks()
	// Establish a baseline instead of replaying schedules missed while the
	// service was stopped.
	s.process(ctx, time.Now(), true)
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			s.process(ctx, now, false)
		}
	}
}

func (s *agentCronScheduler) process(ctx context.Context, now time.Time, baseline bool) {
	cfg, err := config.NewStore().Load(ctx)
	if err != nil {
		log.Printf("mybox: load agent cron settings: %v", err)
		return
	}
	currentProjects := make(map[string]domain.Project, len(cfg.Projects))
	for _, project := range cfg.Projects {
		currentProjects[project.Name] = project
	}
	s.dropRemovedProjects(currentProjects)
	minute := now.Truncate(time.Minute)
	for _, project := range cfg.Projects {
		store := agentcron.NewStore(project.Path, project.Name)
		if !s.ensureLock(project.Name, store) {
			continue
		}
		previous, hasPrevious := s.lastTick[project.Name]
		if baseline || !hasPrevious {
			s.recoverProjectRuns(ctx, project, store)
			s.lastTick[project.Name] = minute
			continue
		}
		if !minute.After(previous) {
			s.monitorProjectRuns(ctx, project, store)
			continue
		}
		// Do not replay missed minutes after a delayed tick.
		s.lastTick[project.Name] = minute
		s.monitorProjectRuns(ctx, project, store)
		if !cfg.AgentCronEnabled {
			continue
		}
		definitions, err := store.List(ctx)
		if err != nil {
			log.Printf("mybox: load agent crons for project %q: %v", project.Name, err)
			continue
		}
		for _, def := range definitions {
			if !cronMatchesMinute(def, minute) || !minute.After(def.CreatedAt) {
				continue
			}
			s.startScheduledRun(ctx, project, store, def, minute)
		}
	}
}

func cronMatchesMinute(def agentcron.Definition, minute time.Time) bool {
	schedule, err := cronParse(def.Expression)
	if err != nil {
		return false
	}
	location, err := time.LoadLocation(def.Timezone)
	if err != nil {
		return false
	}
	localMinute := minute.In(location)
	return schedule.Next(localMinute.Add(-time.Minute)).Equal(localMinute)
}

func (s *agentCronScheduler) ensureLock(project string, store *agentcron.Store) bool {
	if _, exists := s.locks[project]; exists {
		return true
	}
	release, err := store.AcquireSchedulerLock()
	if err != nil {
		if !errors.Is(err, agentcron.ErrSchedulerLocked) && !s.lockWarn[project] {
			log.Printf("mybox: acquire cron scheduler lock for project %q: %v", project, err)
			s.lockWarn[project] = true
		}
		return false
	}
	s.locks[project] = release
	delete(s.lockWarn, project)
	return true
}

func (s *agentCronScheduler) dropRemovedProjects(projects map[string]domain.Project) {
	for name, release := range s.locks {
		if _, ok := projects[name]; ok {
			continue
		}
		release()
		delete(s.locks, name)
		delete(s.lastTick, name)
		delete(s.lockWarn, name)
		for run := range s.activeRuns {
			if run.project == name {
				delete(s.activeRuns, run)
			}
		}
	}
}

func (s *agentCronScheduler) releaseLocks() {
	for name, release := range s.locks {
		release()
		delete(s.locks, name)
	}
}

func (s *agentCronScheduler) startScheduledRun(ctx context.Context, project domain.Project, store *agentcron.Store, def agentcron.Definition, scheduledAt time.Time) {
	release, err := store.AcquireCronLock(ctx, def.Name)
	if err != nil {
		if !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
			log.Printf("mybox: acquire cron lock %q/%q: %v", project.Name, def.Name, err)
		}
		return
	}
	defer release()

	current, err := store.Find(ctx, def.Name)
	if err != nil {
		if !errors.Is(err, agentcron.ErrNotFound) && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
			log.Printf("mybox: recheck agent cron %q/%q: %v", project.Name, def.Name, err)
		}
		return
	}
	if !current.CreatedAt.Equal(def.CreatedAt) || current.Expression != def.Expression || current.Timezone != def.Timezone || current.Prompt != def.Prompt {
		return
	}
	_, err = config.NewStore().WithAgentCronEnabled(ctx, func() error {
		return s.startScheduledRunLocked(ctx, project, store, current, scheduledAt)
	})
	if err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
		log.Printf("mybox: start agent cron %q/%q: %v", project.Name, def.Name, err)
	}
}

func (s *agentCronScheduler) startScheduledRunLocked(ctx context.Context, project domain.Project, store *agentcron.Store, def agentcron.Definition, scheduledAt time.Time) error {
	state, err := store.LoadState(def.Name)
	if err != nil {
		return fmt.Errorf("read state: %w", err)
	}
	if state.LastScheduledAt != nil && !scheduledAt.After(*state.LastScheduledAt) {
		return nil
	}
	activeRunID, hasActiveRun, err := s.findActiveCronRun(project.Name, def.Name, store, state.ActiveRunID)
	if err != nil {
		return fmt.Errorf("check active run: %w", err)
	}
	if hasActiveRun {
		now := time.Now().UTC()
		id := scheduledAt.UTC().Format("20060102T150405Z")
		reason := "previous run is still active"
		if err := store.SaveRun(agentcron.Run{ID: id, Name: def.Name, ScheduledAt: scheduledAt.UTC(), Status: "skipped", StartedAt: now, FinishedAt: &now, FailureReason: &reason}); err != nil {
			return fmt.Errorf("save skipped run: %w", err)
		}
		state.LastScheduledAt = &scheduledAt
		state.ActiveRunID = &activeRunID
		if err := store.SaveState(def.Name, state); err != nil {
			return fmt.Errorf("save state for skipped run: %w", err)
		}
		return nil
	}
	state.ActiveRunID = nil
	startedAt := time.Now().UTC()
	id := scheduledAt.UTC().Format("20060102T150405Z")
	run := agentcron.Run{ID: id, Name: def.Name, ScheduledAt: scheduledAt.UTC(), Status: "running", StartedAt: startedAt}
	if err := store.SaveRun(run); err != nil {
		return fmt.Errorf("save run: %w", err)
	}
	key := agentCronRunKey{project: project.Name, name: def.Name, id: id}
	s.activeRuns[key] = struct{}{}
	state.LastScheduledAt = &scheduledAt
	state.ActiveRunID = &id
	if err := store.SaveState(def.Name, state); err != nil {
		reason := "could not save cron state before starting the session: " + err.Error()
		s.finishCronRunLocked(project, store, run, "failed", &reason)
		return fmt.Errorf("save state before session start: %w", err)
	}
	session, err := s.server.startAgentSession(ctx, project.Name, project.Path, def.Prompt, true)
	if err != nil {
		reason := err.Error()
		s.finishCronRunLocked(project, store, run, "failed", &reason)
		return fmt.Errorf("start session: %w", err)
	}
	run.SessionID = &session.SessionID
	if err := store.SaveRun(run); err != nil {
		return fmt.Errorf("save started run: %w", err)
	}
	return nil
}

func (s *agentCronScheduler) findActiveCronRun(project, name string, store *agentcron.Store, stateRunID *string) (string, bool, error) {
	if stateRunID != nil {
		run, err := store.FindRun(name, *stateRunID)
		if err == nil && isActiveCronStatus(run.Status) {
			return run.ID, true, nil
		}
		if err != nil && !os.IsNotExist(err) {
			return "", false, err
		}
	}
	for key := range s.activeRuns {
		if key.project != project || key.name != name || (stateRunID != nil && key.id == *stateRunID) {
			continue
		}
		run, err := store.FindRun(name, key.id)
		if err == nil && isActiveCronStatus(run.Status) {
			return key.id, true, nil
		}
		if err != nil && !os.IsNotExist(err) {
			return "", false, err
		}
		delete(s.activeRuns, key)
	}
	return "", false, nil
}

func (s *agentCronScheduler) monitorProjectRuns(ctx context.Context, project domain.Project, store *agentcron.Store) {
	keys := make([]agentCronRunKey, 0)
	for key := range s.activeRuns {
		if key.project == project.Name {
			keys = append(keys, key)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].name == keys[j].name {
			return keys[i].id < keys[j].id
		}
		return keys[i].name < keys[j].name
	})
	var p *codexAppServerProcess
	for _, key := range keys {
		run, err := store.FindRun(key.name, key.id)
		if err != nil {
			if !os.IsNotExist(err) {
				log.Printf("mybox: read active agent cron run %q/%q: %v", project.Name, key.name, err)
			}
			delete(s.activeRuns, key)
			continue
		}
		if !isActiveCronStatus(run.Status) {
			if run.FinishedAt != nil && run.SessionID != nil && run.ArchivedAt == nil {
				if run.TokenUsage == nil {
					p, err := s.server.codexAppServer.ensure(ctx, project.Path)
					if err != nil {
						return
					}
					threadKey := codexThreadKey{project: project.Name, thread: *run.SessionID}
					s.server.codexAppServer.trackTokenUsage(threadKey.thread)
					if err := s.server.codexAppServer.monitorThread(ctx, p, threadKey); err == nil {
						if _, ok := s.server.codexAppServer.latestTokenUsage(threadKey.thread); !ok {
							s.server.codexAppServer.waitForTokenUsage(ctx, threadKey.thread, time.Second)
						}
					}
				}
				s.finishCronRun(ctx, project, store, run, run.Status, run.FailureReason)
			} else {
				delete(s.activeRuns, key)
			}
			continue
		}
		if run.SessionID == nil || strings.TrimSpace(*run.SessionID) == "" {
			// Session startup is bounded by the app-server request timeout. A
			// run without an ID after that window can only be an interrupted
			// startup left behind by a service restart or crash.
			if time.Since(run.StartedAt) > codexAppServerRequestTimeout+15*time.Second {
				reason := "mybox stopped before the Codex session ID was recorded"
				s.finishCronRun(ctx, project, store, run, "failed", &reason)
			}
			continue
		}
		if p == nil {
			var err error
			p, err = s.server.codexAppServer.ensure(ctx, project.Path)
			if err != nil {
				return
			}
		}
		threadKey := codexThreadKey{project: project.Name, thread: *run.SessionID}
		s.server.codexAppServer.trackTokenUsage(threadKey.thread)
		if err := s.server.codexAppServer.monitorThread(ctx, p, threadKey); err != nil && isMissingCodexCronSession(err) {
			reason := err.Error()
			s.finishCronRun(ctx, project, store, run, "failed", &reason)
			continue
		}
		turn, err := latestCodexTurn(ctx, p, *run.SessionID)
		if err != nil {
			if isMissingCodexCronSession(err) {
				reason := err.Error()
				s.finishCronRun(ctx, project, store, run, "failed", &reason)
			}
			continue
		}
		status := agentStatus(turn.Status, s.server.codexAppServer.pendingStatus(project.Name, *run.SessionID))
		if status == "running" || status == "waiting_approval" || status == "waiting_input" {
			if run.Status != status {
				run.Status = status
				if err := store.SaveRun(run); err != nil {
					log.Printf("mybox: update agent cron run %q/%q: %v", project.Name, run.Name, err)
				}
			}
			continue
		}
		s.finishCronRun(ctx, project, store, run, status, nil)
	}
}

func (s *agentCronScheduler) recoverProjectRuns(ctx context.Context, project domain.Project, store *agentcron.Store) {
	runs, err := store.ListRuns(ctx, "", 0)
	if err != nil {
		log.Printf("mybox: recover agent cron runs for project %q: %v", project.Name, err)
		return
	}
	for _, run := range runs {
		if isActiveCronStatus(run.Status) || (run.SessionID != nil && run.ArchivedAt == nil && run.FinishedAt != nil) {
			s.activeRuns[agentCronRunKey{project: project.Name, name: run.Name, id: run.ID}] = struct{}{}
		}
	}
}

func (s *agentCronScheduler) finishCronRun(ctx context.Context, project domain.Project, store *agentcron.Store, run agentcron.Run, status string, reason *string) {
	release, err := store.AcquireCronLock(ctx, run.Name)
	if err != nil {
		if !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
			log.Printf("mybox: acquire cron lock to finish %q/%q: %v", project.Name, run.Name, err)
		}
		return
	}
	defer release()
	s.finishCronRunLocked(project, store, run, status, reason)
}

func (s *agentCronScheduler) finishCronRunLocked(project domain.Project, store *agentcron.Store, run agentcron.Run, status string, reason *string) {
	changed := false
	if run.FinishedAt == nil {
		run.Status = status
		run.FailureReason = reason
		finished := time.Now().UTC()
		run.FinishedAt = &finished
		changed = true
	}
	if run.TokenUsage == nil && run.SessionID != nil {
		if usage, ok := s.server.codexAppServer.latestTokenUsage(*run.SessionID); ok {
			run.TokenUsage = &usage
			changed = true
		}
	}
	if changed {
		if err := store.SaveRun(run); err != nil {
			log.Printf("mybox: finish agent cron run %q: %v", run.Name, err)
			return
		}
	}
	if run.TokenUsage != nil && run.SessionID != nil {
		s.server.codexAppServer.forgetTokenUsage(*run.SessionID)
	}
	state, err := store.LoadState(run.Name)
	if err == nil && state.ActiveRunID != nil && *state.ActiveRunID == run.ID {
		state.ActiveRunID = nil
		if err := store.SaveState(run.Name, state); err != nil {
			log.Printf("mybox: clear agent cron state %q: %v", run.Name, err)
		}
	}
	key := agentCronRunKey{project: project.Name, name: run.Name, id: run.ID}
	if run.SessionID == nil || strings.TrimSpace(*run.SessionID) == "" || run.ArchivedAt != nil {
		delete(s.activeRuns, key)
		return
	}
	if run.ArchiveAttemptedAt != nil && time.Since(*run.ArchiveAttemptedAt) < agentCronArchiveRetryInterval {
		return
	}
	attemptedAt := time.Now().UTC()
	run.ArchiveAttemptedAt = &attemptedAt
	if err := store.SaveRun(run); err != nil {
		log.Printf("mybox: record agent cron archive attempt %q: %v", run.Name, err)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), codexAppServerRequestTimeout)
	defer cancel()
	p, err := s.server.codexAppServer.ensure(ctx, project.Path)
	if err == nil {
		var archived bool
		archived, err = codexProjectThreadInArchiveState(ctx, p, project.Path, *run.SessionID, true)
		if err == nil && !archived {
			_, err = p.request(ctx, "thread/archive", map[string]string{"threadId": *run.SessionID})
		}
	}
	if err != nil {
		message := err.Error()
		run.ArchiveError = &message
		if saveErr := store.SaveRun(run); saveErr != nil {
			log.Printf("mybox: record agent cron archive failure %q: %v", run.Name, saveErr)
		}
		log.Printf("mybox: archive agent cron session %q/%q: %v", project.Name, run.Name, err)
		return
	}
	archivedAt := time.Now().UTC()
	run.ArchivedAt = &archivedAt
	run.ArchiveError = nil
	if err := store.SaveRun(run); err != nil {
		log.Printf("mybox: record archived agent cron session %q: %v", run.Name, err)
		return
	}
	s.server.codexAppServer.forgetTokenUsage(*run.SessionID)
	delete(s.activeRuns, key)
}

func isMissingCodexCronSession(err error) bool {
	if isCodexThreadNotResumable(err) {
		return true
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "thread not found") || strings.Contains(message, "unknown thread id")
}

func isActiveCronStatus(status string) bool {
	return status == "running" || status == "waiting_approval" || status == "waiting_input"
}

func cronParse(expression string) (cron.Schedule, error) {
	return cron.ParseStandard(expression)
}
