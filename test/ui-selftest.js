// Runs the app's built-in UI self-test (PHOTOBOT_SELFTEST) against a real, fully
// hardened build: real mouse clicks on the face-recognition switch and "Copy
// diagnostics". Prints the report and fails if either doesn't work.
// Usage: node test/ui-selftest.js --exe dist/win-unpacked/BoniGallery.exe
const { spawn } = require('child_process');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const exe = path.resolve(process.argv[process.argv.indexOf('--exe') + 1]);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-selftest-'));
const out = path.join(TMP, 'report.json');
const lib = path.join(TMP, 'library');
fs.cpSync(path.join(__dirname, 'fixtures', 'library'), lib, { recursive: true });

const p = spawn(exe, process.platform === 'linux' ? ['--no-sandbox'] : [], {
  env: { ...process.env, PHOTOBOT_DATA_DIR: path.join(TMP, 'data'), PHOTOBOT_DEFAULT_FOLDERS: lib, PHOTOBOT_SELFTEST: out },
  stdio: 'ignore',
});
const deadline = Date.now() + 120000;
const timer = setInterval(() => {
  if (!fs.existsSync(out) && Date.now() < deadline) return;
  clearInterval(timer);
  try {
    p.kill();
  } catch {
    /* already gone */
  }
  try {
    assert.ok(fs.existsSync(out), 'self-test wrote no report (app hung or crashed)');
    const r = JSON.parse(fs.readFileSync(out, 'utf8'));
    console.log(JSON.stringify(r, null, 1));
    const after = r.steps.find((s) => s.name === 'after switch +3000ms');
    assert.equal(after?.switchState, 'true', 'the switch did not turn on');
    assert.equal(after?.savedSmart, true, 'the setting was not saved');
    const diag = r.steps.find((s) => s.name === 'after diagnostics');
    assert.ok(diag?.clipboardChars > 100, 'Copy diagnostics put nothing on the clipboard');
    assert.equal(diag?.dialogOpen, true, 'the diagnostics window did not open');
    assert.deepEqual(r.errors, []);
    console.log('\nUI self-test passed.');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 });
  }
}, 1000);
