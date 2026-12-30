import { createRoot } from 'react-dom/client'
import { TeachingPage } from './Lesson'

declare const __LESSON_PACK__: boolean
createRoot(document.getElementById('root')!).render(<TeachingPage offline={__LESSON_PACK__} />)
