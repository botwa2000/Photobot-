# Microsoft Store listing (English)

Upload `BoniGallery-Store-x.y.z.msix` (artifact **BoniGallery-Store** of the GitHub build). It is unsigned on purpose: the Store signs it.

**Category:** Photo & video. **Privacy policy:** https://bonitool.com/privacy/bonigallery
**Website:** https://bonitool.com. **Support:** https://bonitool.com/imprint

## Short description

A private photo and video gallery for your own folders. Fast, offline, without an account.

## Description

BoniGallery shows all the photos and videos on your PC in one place. Add your folders, and it finds everything inside them and sorts it by date. Your files stay where they are, and nothing is uploaded: no account, no cloud, no ads.

Browse by year, month or day, or jump anywhere with the timeline. Find pictures by place, person, tag, camera or date, and combine them: Anna, Lisbon, 2026.

Face recognition is optional and off until you switch it on. It runs entirely on your PC. Name someone once and their other photos are found for you. If it got something wrong, merge, split or undo.

BoniGallery also prints, rotates, copies and compresses pictures and videos. "Open map" is the only feature that goes online, and only when you click it.

HEIC and RAW previews come from Windows. If they are missing, install the free HEIF Image Extensions and Raw Image Extension from the Microsoft Store.

BoniGallery includes FFmpeg (GPL v3) for videos. Place names: GeoNames (CC BY 4.0).

## Features

- All your folders in one timeline: years, months, days
- Made for big libraries, tested with more than 130,000 photos and videos
- Places from GPS data, looked up offline
- Optional face recognition that stays on your PC
- Search and filters you can combine
- Reads names and keywords already saved in your photos
- Compress photos and videos to save space
- Light and dark theme
- No account, no ads, no tracking

## Search terms

photo gallery, photo organizer, photo viewer, video gallery, face recognition, offline photos, private gallery

## What's new

Leave empty for the first submission (Partner Center asks for that).

1.1.0:
- Settings have a field for your activation key from bonitool.com
- BoniGallery is still free, with all features and without a key

1.0.2:
- The privacy policy and contact are now at bonitool.com

## Why the app needs runFullTrust

BoniGallery is a desktop app built with Electron. It needs full trust to run as a desktop program, to read the photo folders the user chooses on any drive, to watch them for changes, and to start its bundled FFmpeg program for video previews.

## Notes for certification

Entered on Partner Center → Additional Testing Information.

No account is needed. On first start, choose "Add my Pictures folder" or "Choose a folder" and pick any folder with photos. Face recognition is off by default (Settings > Face recognition & smart tags). It runs locally on the PC; no biometric data leaves the device. The app makes no network requests.
