# Notes for Claude

## Microsoft Store packages

- The app is published in the Microsoft Store as **BoniGallery** (publisher Bonifatus, package `Bonifatus.BoniGallery`).
- CI (`.github/workflows/build.yml`) builds the Store package on every push to main: artifact `BoniGallery-Store`, an `.msix`.
- The owner keeps the packages to upload on their Windows PC in
  `%USERPROFILE%\OneDrive\Documents\Biz\photobot\packages\<version>\`.
  `scripts/get-store-package.ps1` creates that folder and downloads the latest successful build's `.msix` into it.
  When a new package is ready for upload, point the owner to that script (or, with access to their computer, run it there).
- Partner Center refuses packages with MinVersion 10.0.17134.0 or lower; keep `build.appx.minVersion` at 10.0.17763.0 or higher.
- Raise `version` in package.json for every Store update.
