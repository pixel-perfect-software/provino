---
"provino": minor
"@provino/env-happy-dom": minor
---

A project with no dialect can set `environment: 'happy-dom'`. The new `@provino/env-happy-dom` gives each file a fresh `GlobalWindow`, puts it on the worker's global and removes it exactly afterwards (`abort()` then `close()` at teardown), and `provino/environment` exports `happyDomEnvironment`. `happy-dom` (`>=21 <22`) is an optional peer dependency; jsdom stays the default. happy-dom already has `matchMedia`, `ResizeObserver`, `scrollIntoView`, `animate` and client rects, so no stand-ins are installed.
