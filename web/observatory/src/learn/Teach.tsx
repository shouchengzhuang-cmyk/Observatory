import { lazy, Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Evidence } from './lessons'

const Lesson = lazy(() => import('./Lesson'))

export default function Teach({
  source,
  label = '教学模式',
  title,
  className,
}: {
  source?: Evidence | (() => Evidence)
  label?: string
  title?: string
  className?: string
}) {
  const [opened, setOpened] = useState<{ source?: Evidence }>()
  // A fresh poll must not move the learner to an unrelated event. The caller
  // unmounts this button and its dialog when the relevant evidence disappears.
  return (
    <>
      <button
        type="button"
        className={className}
        title={title}
        aria-haspopup="dialog"
        onClick={() => setOpened({ source: typeof source === 'function' ? source() : source })}
      >
        {label}
      </button>
      {opened &&
        createPortal(
          <Suspense fallback={<div role="status">正在打开只读讲解…</div>}>
            <Lesson source={opened.source} close={() => setOpened(undefined)} />
          </Suspense>,
          document.body,
        )}
    </>
  )
}
