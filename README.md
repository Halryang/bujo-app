# BuJo · Byword Edition (Static PWA Shell)

Static client-only modular web app shell for mobile & tablet access (Galaxy / iPad).

- **No personal notes or secrets bundled**: Connect your own private GitHub repository (`owner/repo`) and Fine-grained Personal Access Token in the in-app settings dialog.
- **Device-local storage**: Your PAT is stored in browser `localStorage`; vault cache and offline write queue (Outbox) are stored locally in `IndexedDB`.
- **Optional external link previews**: YouTube link title resolution via `noembed.com` can be disabled at any time in settings, the status bar, or the `⋯` menu.