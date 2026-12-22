# BoniGallery

A private photo and video gallery for Windows. Add your folders and BoniGallery finds every photo and video inside them, including all subfolders. Browse them by year, month or day, find them by people, places and tags, and view them full screen. Everything stays on your PC.

## Install

1. Open the [**Releases**](../../releases) page and download **BoniGallery-Setup-x.y.z.exe**.
   You can also open the latest run under [**Actions**](../../actions) and download **BoniGallery-Setup** under *Artifacts* (it's a zip that contains the installer).
2. Run the installer. BoniGallery isn't code-signed, so Windows SmartScreen may show "Windows protected your PC". Click **More info → Run anyway**.
3. Start BoniGallery from the Start menu or the desktop shortcut.

There is also **BoniGallery-Portable-x.y.z.exe**, which runs without installing.

Five short pages explain BoniGallery at the start. Skip them, tick "Don't show this again", or open them again under Settings → About. Then add your Pictures folder or choose another one. You can add more folders under **Folders → Add folder**, or drag them from File Explorer onto the window.

**Coming from Photobot?** BoniGallery is the new name of Photobot (since version 1.0). On its first start it takes over your library with all names, tags, favorites and thumbnails. The old folder `%APPDATA%\Photobot`, including any face data in it, stays as it was. Delete it once you are happy with BoniGallery.

## What it does

- **Library**: all photos and videos, newest first. View them by **Years**, **Months**, **Days** or **All**, as a **list** or as **small / medium / large** thumbnails. The year bar on the right jumps through time.
- **Viewer**: full-size photos with zoom (mouse wheel, double-click) and pan, and videos with playback. Includes a filmstrip, slideshow, rotate (stored in BoniGallery; your file isn't changed), favorites, "Show in folder", "Open with default app" and delete (to the Recycle Bin).
- **Details**: date taken, camera settings, place, people, tags and file info.
- **Search**: type a name, place, tag, camera, year or any word. Suggestions turn into filter chips you can combine, for example *Anna + Lisbon + 2026*.
- **Filters**: photos/videos, favorites, people, places, tags, camera, date range and folder.
- **People**: imports name tags already saved in your photos (Windows Photo Gallery, Lightroom, Picasa, digiKam). You can add names in the viewer, or select many photos and choose *Add person*. Rename or merge people on the People page.
- **Places**: built from the GPS data in photos and videos, and looked up offline. Grouped by country and city.
- **Tags**: imports keywords saved in your files. You can add your own one at a time or in bulk.
- **Actions**: rotate many photos at once, print (one photo per page, Windows print dialog), copy a picture to paste anywhere, and **Edit with…** Paint, Paint.NET, GIMP, Photoshop and other installed editors, the default app, or any app you choose.
- **Compress** (select photos/videos → *Compress*, or Edit → Compress…): three levels, with the expected size shown before you start.

  | Level | Photos | Videos | Typical saving |
  |---|---|---|---|
  | **High quality** | up to 4096 px, JPEG 90% | H.264 CRF 23, keeps resolution up to 4K | 40–60% |
  | **Medium** | up to 2560 px, JPEG 80% | H.264 CRF 27, up to 1080p | 70–85% |
  | **Small files** | up to 1600 px, JPEG 65% | H.264 CRF 31, up to 720p | 85–95% |

  By default the compressed copies go to `Pictures\BoniGallery compressed` (you can change the folder), and the originals are left as they are. **Replace the originals** saves disk space: each original goes to the Recycle Bin, but only after its smaller version has been written. Date taken, GPS place, camera, tags and people are written into the new files, and file dates are kept. A file that wouldn't get at least 5% smaller is skipped. Videos are converted with the bundled FFmpeg at low priority, and you can stop at any time.
- **Timeline**: hover over the year bar on the right to see every month and the date under the pointer (the exact day in Days view), then click or drag to jump. The date bar at the top opens a calendar where days with photos are highlighted.
- **Face recognition & smart tags** (optional, off by default, Settings): finds faces on your PC and groups the same person under "Who is this?". Name them once and their photos are tagged, and new photos are recognised automatically. On the People page you answer "Same person?" questions, merge people who were recognised twice, review someone's faces and split off wrong ones ("Select similar" finds the rest), hide strangers, and undo any of it. It also suggests tags like *dog*, *car*, *cake* or *boat*. Everything runs offline, with a graphics card when available. "Delete face data" removes it all.
- **Folders**: scans all subfolders, notices new, changed and deleted files while running, handles drives that are unplugged, and lets you choose which file types to include.
- **Dark mode**: follows Windows, or set it yourself in Settings.

Supported files: JPG, PNG, HEIC/HEIF, AVIF, WEBP, GIF, BMP, TIFF, RAW (DNG, CR2, CR3, NEF, ARW, ORF, RW2, RAF…), MP4, MOV, M4V, AVI, MKV, WMV, 3GP, MTS. HEIC and RAW thumbnails come from Windows itself. If they don't show, install the free **HEIF Image Extensions** and **Raw Image Extension** from the Microsoft Store.

### Security

BoniGallery treats every file it scans as potentially hostile. Images are decoded only in a sandboxed process, and metadata is parsed in memory-limited workers. The window has no Node.js access and a strict Content-Security-Policy. All network access is blocked, and the shipped exe is locked with Electron fuses. Every build runs a suite of attack tests on Windows. See [SECURITY.md](SECURITY.md) for the full threat model.

To check a download before you run it, compare its hash with `SHA256SUMS.txt` from the release (in PowerShell: `Get-FileHash .\BoniGallery-Setup-*.exe`).

### Privacy

BoniGallery never uploads anything. It never changes, moves or renames your files, except when you choose **Compress → Replace the originals**, and then the originals go to the Recycle Bin. Its index (a SQLite database) and thumbnail cache live in `%APPDATA%\BoniGallery` (Microsoft Store version: `%LOCALAPPDATA%\Packages\Bonifatus.BoniGallery_d1qeh94jwjyq6`). Thumbnails of deleted or removed photos are erased automatically, and **Settings → Clear thumbnail cache** empties the cache. Uninstalling keeps the data folder; delete it to remove everything. Windows removes the Store version's data when you uninstall it. See the [privacy policy](PRIVACY.md).

### Troubleshooting

Press **Ctrl+Shift+D** at any time, even if the window seems stuck. It copies a diagnostics report and saves it on your Desktop as `BoniGallery diagnostics.txt`. BoniGallery also records in its log when the window stops responding, and why.

### Keyboard

`← →` previous/next · `F` favorite · `R` rotate · `Ctrl+C` copy · `Ctrl+P` print · `I` info panel · `S` slideshow · `Del` delete · `+ − 0` zoom · `Esc` back · `Ctrl+K` search · `Ctrl+A` select all · Ctrl/Shift-click to select several.

## Microsoft Store

The Store is the free way to ship without the SmartScreen warning: Microsoft signs the package. CI builds the Store package (`BoniGallery-Store` artifact, an `.msix` file) on every run, installs it and tests it. The app's Store identity is in `package.json` (`build.appx`); the listing texts and screenshots are in [`store/`](store/listing.md). For automatic submission, set these in the repository (Settings → Secrets and variables → Actions):

| Kind | Name | Where to find it |
|---|---|---|
| Variable | `MSSTORE_APP_ID` | Product identity → Store ID (e.g. `9N…`); turns on automatic submission |
| Secret | `PARTNER_CENTER_TENANT_ID` | Partner Center → Account settings → User management → Microsoft Entra applications |
| Secret | `PARTNER_CENTER_CLIENT_ID` | Same page: the app's client ID (give it the Manager role) |
| Secret | `PARTNER_CENTER_CLIENT_SECRET` | Same page: Add new key |
| Secret | `PARTNER_CENTER_SELLER_ID` | Account settings → Legal info → Developer → Seller ID |

The first submission is done by hand in Partner Center: upload the `.msix` from the `BoniGallery-Store` artifact, fill in the age rating, pricing and listing, and use this repository's [PRIVACY.md](PRIVACY.md) as the privacy policy URL. After that, pushing a tag such as `v1.0.1` builds the package and submits it for certification automatically (the `store` job).

To fetch the latest package on your PC, run `scripts\get-store-package.ps1` in PowerShell (needs the GitHub CLI). It saves the `.msix` in `%USERPROFILE%\OneDrive\Documents\Biz\photobot\packages\<version>\` and opens that folder.

Raise `version` in `package.json` for every Store update: the Store refuses a package whose version isn't higher than the last one.

## Development

Requires Node.js 22+.

```bash
npm install
npm start            # run the app
npm test             # unit tests
node test/e2e.js           # end-to-end test (drives the real app; on Linux use xvfb-run)
node test/people-e2e.js    # People page: merge, split, undo
node test/security-e2e.js  # attack tests: hostile files, XSS, IPC, navigation, network
npm run dist:test          # packaged test build (debugger fuse on) for the tests above
npm run dist         # build the Windows installer into dist/ (on Windows)
npm run dist:store   # only the Microsoft Store package
```

Code layout:

- `src/main/`: Electron main process
  - `db.js`: SQLite index (built-in `node:sqlite`)
  - `scanner.js`: folder walking and watching
  - `metadata.js`: EXIF/XMP for photos, MP4/MOV atoms for videos, dates from file names
  - `geo.js`: offline reverse geocoding
  - `thumbs.js`: Windows shell thumbnails plus cache
  - `recognition.js`: runs the hidden analyzer window; `people-store.js`: who is who (matching, merge, split, undo)
- `src/preload/`: the safe bridge to the window
- `src/renderer/`: the user interface (plain HTML/CSS/JS, virtualized grid)
- `.github/workflows/build.yml`: builds and tests on Windows. Push a tag (`git tag v0.1.0 && git push --tags`) to publish a release.

Faces: [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) (MIT) and [SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) (Apache 2.0) from OpenCV Zoo, in `models/` with their licences, on [ONNX Runtime](https://onnxruntime.ai/) (MIT). Objects: [Human](https://github.com/vladmandic/human) (MIT).

Place names: [GeoNames](https://www.geonames.org/), CC BY 4.0 (`npm run cities` regenerates `src/main/data/cities.tsv`).
