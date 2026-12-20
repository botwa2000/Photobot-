// CI only: installs the Microsoft Store package the way the Store does, and checks that it
// runs inside Windows' app container rules, takes over the library of an earlier version,
// makes thumbnails itself, and leaves the earlier library alone when it is uninstalled.
// The package is unsigned (the Store signs it), so a copy is signed with a throw-away
// certificate, which this machine is told to trust. That is why it refuses to run elsewhere.
// Usage: node test/store-test.js dist/BoniGallery-Store-X.Y.Z.msix
const { spawn, spawnSync } = require('child_process');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

if (process.platform !== 'win32' || !process.env.GITHUB_ACTIONS) {
  console.log('skip - runs on the build server only');
  process.exit(0);
}
const pkg = path.resolve(process.argv[2]);
const FAMILY = 'Bonifatus.BoniGallery_d1qeh94jwjyq6';
const OLD = path.join(process.env.APPDATA, 'Photobot');
const ROOT = path.join(process.env.LOCALAPPDATA, 'Packages', FAMILY);
const DATA = path.join(ROOT, 'LocalCache', 'BoniGallery');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-store-'));
const LIB = path.join(TMP, 'library');
fs.cpSync(path.join(__dirname, 'fixtures', 'library'), LIB, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Windows PowerShell finds its own modules only when it doesn't inherit another PowerShell's path.
const psEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
function ps(script) {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `$ErrorActionPreference='Stop'; Import-Module Microsoft.PowerShell.Security; ${script}`], { encoding: 'utf8', env: psEnv });
  if (r.status !== 0) throw new Error(`${script}\n${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}
const thumbs = (dir) => (fs.existsSync(path.join(dir, 'thumbs')) ? fs.readdirSync(path.join(dir, 'thumbs'), { recursive: true }).filter((f) => f.endsWith('.jpg')) : []);
function read(dir, fn) {
  let db;
  try {
    db = new DatabaseSync(path.join(dir, 'photobot.db'), { readOnly: true });
    return fn(db);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
const items = (dir) => read(dir, (db) => db.prepare('SELECT COUNT(*) AS n FROM items').get().n) || 0;
async function until(what, fn, ms = 90000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const r = fn();
    if (r) return r;
  }
  throw new Error(`timed out: ${what}`);
}

(async () => {
  try {
    assert.ok(!fs.existsSync(OLD), 'this machine already has a Photobot library');
    // A library as an earlier version left it, with a person named by hand.
    const exe = path.join(path.dirname(pkg), 'win-unpacked', 'BoniGallery.exe');
    const p = spawn(exe, [], { env: { ...process.env, PHOTOBOT_DATA_DIR: OLD, PHOTOBOT_DEFAULT_FOLDERS: LIB }, stdio: 'ignore' });
    await until('old library', () => items(OLD) >= 9 && thumbs(OLD).length >= 5);
    spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F']);
    await sleep(2000);
    const db = new DatabaseSync(path.join(OLD, 'photobot.db'));
    db.exec("INSERT INTO people (name) VALUES ('Store Test Person')");
    db.close();
    // Half of the thumbnails have to be made by the packaged app itself.
    const had = thumbs(OLD);
    for (const f of had.filter((_, i) => i % 2)) fs.unlinkSync(path.join(OLD, 'thumbs', f));
    const kept = thumbs(OLD).length;

    const signed = path.join(TMP, 'signed.msix');
    fs.copyFileSync(pkg, signed);
    const kits = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
    const signtool = fs.readdirSync(kits).sort().reverse().map((v) => path.join(kits, v, 'x64', 'signtool.exe')).find((f) => fs.existsSync(f));
    const cer = path.join(TMP, 'test.cer');
    const thumb = ps(`$c = New-SelfSignedCertificate -Type Custom -Subject 'CN=C5C4F8C4-92B6-4E8A-A479-D8B0B3F05014' -KeyUsage DigitalSignature -CertStoreLocation Cert:\\CurrentUser\\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={text}'); Export-Certificate -Cert $c -FilePath '${cer}' | Out-Null; Import-Certificate -FilePath '${cer}' -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople | Out-Null; $c.Thumbprint`);
    const s = spawnSync(signtool, ['sign', '/fd', 'SHA256', '/sha1', thumb, signed], { encoding: 'utf8' });
    assert.equal(s.status, 0, s.stdout + s.stderr);
    ps(`Add-AppxPackage -Path '${signed}'`);
    const info = JSON.parse(ps(`Get-AppxPackage Bonifatus.BoniGallery | Select-Object PackageFamilyName,Version,InstallLocation | ConvertTo-Json`));
    assert.equal(info.PackageFamilyName, FAMILY);
    console.log(`  ok - installed ${info.PackageFamilyName} ${info.Version}`);

    spawnSync('explorer.exe', [`shell:AppsFolder\\${FAMILY}!BoniGallery`]);
    await until('library taken over', () => items(DATA) >= 9);
    const names = read(DATA, (d) => d.prepare('SELECT name FROM people').all().map((r) => r.name));
    assert.ok(names.includes('Store Test Person'), names.join());
    console.log('  ok - took over the earlier library with its names');
    await until('thumbnails', () => thumbs(DATA).length > kept);
    console.log(`  ok - ${kept} thumbnails taken over, more made by the packaged app (${thumbs(DATA).length})`);
    const rep = await until('installation check', () => read(DATA, (d) => JSON.parse(d.prepare("SELECT value FROM settings WHERE key = 'installCheck'").get()?.value || 'null')));
    assert.equal(rep.ok, true, JSON.stringify(rep));
    assert.equal(rep.program.status, 'ok', JSON.stringify(rep.program));
    console.log(`  ok - installation check passed (${rep.program.files} files)`);
    assert.ok(!fs.existsSync(path.join(process.env.APPDATA, 'BoniGallery')), 'the Store version must not use %APPDATA%');

    spawnSync('taskkill', ['/IM', 'BoniGallery.exe', '/T', '/F']);
    await sleep(2000);
    ps('Get-AppxPackage Bonifatus.BoniGallery | Remove-AppxPackage');
    await until('data removed', () => !fs.existsSync(DATA), 30000);
    assert.ok(items(OLD) >= 9 && thumbs(OLD).length === kept, 'the earlier library was changed');
    console.log("  ok - uninstalling removes the app's data and leaves the earlier library alone");
    console.log('\nStore package checks passed.');
  } catch (e) {
    console.error(e);
    try {
      console.error(fs.readFileSync(path.join(DATA, 'photobot.log'), 'utf8').slice(-4000));
    } catch {
      /* no log */
    }
    process.exitCode = 1;
  } finally {
    spawnSync('taskkill', ['/IM', 'BoniGallery.exe', '/T', '/F']);
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 });
  }
})();
