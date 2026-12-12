# Avatar handoff (branch claude/mobile-css-viewport)

All person avatars outside the profile page are now circular through one shared rule set
in `css/base.css` ("Shared round avatars") plus an id-level override at the end of
`css/responsive.css` for the sidebar identity card and the customer hero.

## No JS change needed in sibling-owned files

- `js/components/sidebar.js` renders `#sidebarIdentityAvatar.sidebar-identity-avatar` and
  `#sidebarCompactAvatar.sidebar-user-avatar`; both are covered by CSS (50%, 1/1, overflow hidden,
  image `object-fit: cover` already set inline by `_fitSidebarAvatarImage`).
- `js/tasks-page.js` renders no avatar element (no `avatar`/`initials` markup), so there is nothing to round.

## Left for the profile owner (session A: `css/profile-page.css`, `js/profile-page.js`)

- Every `profile-*avatar*` class (`profile-avatar`, `profile-avatar-wrap`, `profile-avatar-ring`,
  `profile-avatar-editor`, `profile-avatar-preview`, `profile-work-avatar` in `css/profile-my-day.css`,
  `.profile-avatar-section` in `css/account-access-editor.css`) was deliberately not touched.
  Apply the same rule set: `border-radius: 50%; aspect-ratio: 1 / 1; object-fit: cover; overflow: hidden; flex-shrink: 0`.
- `css/profile-page.css:400` still uses `min-height: calc(100vh - 64px)`; use `100vh` fallback + `100dvh`.

## Intentionally not circular

- `.assistant-rail-avatar*` (Klieshnia AI mascot / robot face in the assistant rail) is a character, not a person photo.
