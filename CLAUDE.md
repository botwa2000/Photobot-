# Notes for Claude

## Microsoft Store packages

- Store name **BoniGallery** (publisher Bonifatus, package `Bonifatus.BoniGallery`). Live in the Store since the first submission of 2026-12-26. Submit only after the owner's explicit yes; a pushed `v*` tag submits by itself.
- CI (`.github/workflows/build.yml`) builds the Store package on every push to main: artifact `BoniGallery-Store`, an `.msix`.
- The owner keeps the packages to upload on their Windows PC in
  `%USERPROFILE%\OneDrive\Documents\Biz\photobot\packages\<version>\`.
  `scripts/get-store-package.ps1` creates that folder and downloads the latest successful build's `.msix` into it.
  When a new package is ready for upload, point the owner to that script (or, with access to their computer, run it there).
- Partner Center refuses packages with MinVersion 10.0.17134.0 or lower; keep `build.appx.minVersion` at 10.0.17763.0 or higher.
- Raise `version` in package.json for every Store update; Partner Center refuses the same or a lower version.
- Identity (`build.appx`) must match Partner Center → BoniGallery → Product identity exactly:
  `Bonifatus.BoniGallery`, `CN=C5C4F8C4-92B6-4E8A-A479-D8B0B3F05014`, display name BoniGallery. Store ID `9NVP58Q0Z9XZ`.
  The `.msix` file name doesn't matter; don't rename it.
- Check a package before upload: `pwsh -NoProfile -File "...\Biz\pdfBot\packages\validate-msix.ps1" <path.msix>`
  (unpacks to %TEMP%\msix-check-*; delete that copy afterwards). 1.0.0 (build #39, becf10a) passed.
- Building the `.msix` locally: electron-builder's bundled makepri fails on this PC; set
  `ELECTRON_BUILDER_WINDOWS_KITS_PATH='C:\Program Files (x86)\Windows Kits\10\bin\10.0.19041.0\x64'`.
- The owner uploads in Partner Center in their own browser. Listing texts are in `store/listing.md`, screenshots in `store/screenshots/`.
  Face data: Properties → "Windows can include this product's data in automatic backups to OneDrive" stays off.
- Automatic submission (`store` job, on `v*` tags) needs the four `PARTNER_CENTER_*` secrets and the variable `MSSTORE_APP_ID`.
  All are set and sign-in works since 2026-12-21 (if it fails with AADSTS7000215, the key's Secret ID was saved instead of its Value). `store-check.yml` (read-only) checks access. The first submission is manual.
- **Upload a package without Partner Center** (the browser tools take only 10 MB): `gh workflow run store-draft.yml --ref main -f step=draft -f build=<run ID of the build>`
  replaces the open draft with that package and the texts of `store/listing.md`; the privacy, website and support links can only be changed in Partner Center → Properties (the API ignores them). Submits nothing. `-f step=submit` starts certification: only after the owner's explicit yes.
- Public links (privacy policy, website, support) go to bonitool.com, never to GitHub: the repository becomes private.
  The policy exists twice, `PRIVACY.md` here and `content/privacy/<language>/bonigallery.md` in the repository `bonitool`: change both. CI keeps build files for one day only.

## Introduction slides

`src/renderer/js/intro.js` and `css/intro.css` are shared with BoniDMS and pdfBot: keep the copies the same. Only `slides.js` (texts and pictures) differs. Tests set `PHOTOBOT_SKIP_INTRO`.

## Activation keys

`src/main/keys.js` checks keys from bonitool.com offline; `keys.json` holds the public half of the signing key. `keys.js` and `test/unit/keys.test.js` are the same in BoniDMS, BoniGallery and BoniPDF: keep the copies the same. The site makes the keys (`src/keys.js` in the repository `bonitool`).

## Free and Plus

`src/main/plus.js` (the same in all three apps) decides whether the free version's limits apply; `plus.json` holds them: 3 people named by their faces, 10 files per compression.
**`"on": false` means nothing is limited. Turn it on only when buying works (Stripe) and the owner says so.** `BONI_PLUS=on` shows the limits in a development run; `test/plus-e2e` checks them.
Rules agreed with the owner: opening, searching, saving, exporting and backups are never limited; no reminders, the price page is offered only when a limit is reached; whoever used the app before keeps every feature.
The link `bonigallery://key/<key>` enters a key (registered through `build.protocols` in the Store package).
