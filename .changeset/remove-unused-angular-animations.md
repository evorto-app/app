---
default: patch
---

# Remove unused Angular animations dependency and providers

- remove the unused `@angular/animations` dependency and `provideAnimationsAsync()` from application bootstrap,
- remove redundant `provideNoopAnimations()` providers from Angular component unit tests without changing runtime or test behavior.
