import { lazy, Suspense } from 'react'
import type { MonacoEditorProps } from './MonacoEditorImpl'

const MonacoEditorImpl = lazy(async () => {
  await import('../monaco-setup')
  return import('./MonacoEditorImpl')
})

export default function MonacoEditor(props: MonacoEditorProps) {
  const { ariaLabel, className, height = '60vh' } = props

  return (
    <Suspense
      fallback={(
        <div
          aria-label={ariaLabel ? `Loading ${ariaLabel}` : 'Loading editor'}
          aria-busy="true"
          className={className}
          role="status"
          style={{ height }}
        />
      )}
    >
      <MonacoEditorImpl {...props} />
    </Suspense>
  )
}
