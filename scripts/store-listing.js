'use strict';
/**
 * Second half of a Store submission (the first is `msstore publish --noCommit`, which leaves a
 * draft with the new package): puts the texts of store/listing.md into that draft, reads it back,
 * and only then hands it to certification. If anything is off, the draft stays a draft.
 * With --draft it stops before certification; with --submit it only checks the draft and hands it over.
 */
const fs = require('node:fs');
const path = require('node:path');

// Limits of the Microsoft Store submission API.
const LIMITS = { description: 10000, shortDescription: 1000, releaseNotes: 1500, features: 20, feature: 200, keywords: 7, notes: 2000 };
const API = 'https://manage.devcenter.microsoft.com';

function parseListing(markdown, version) {
  const sections = {};
  for (const part of markdown.replace(/\r\n/g, '\n').split(/^## /m).slice(1)) {
    const end = part.indexOf('\n');
    sections[part.slice(0, end).trim()] = part.slice(end + 1).trim();
  }
  const need = (name) => {
    if (!sections[name]) throw new Error(`store/listing.md: "${name}" is missing`);
    return sections[name];
  };
  const news = need("What's new").split(/^(?=\d+\.\d+\.\d+:$)/m).find((p) => p.startsWith(`${version}:\n`));
  if (!news) throw new Error(`store/listing.md: "What's new" has nothing for ${version}`);
  const link = (name) => {
    const url = markdown.match(new RegExp(`\\*\\*${name}:\\*\\* (https://\\S+?)\\.?(?=\\s|$)`))?.[1];
    if (!url) throw new Error(`store/listing.md: the ${name} link is missing`);
    return url;
  };
  const out = {
    privacyPolicy: link('Privacy policy'),
    websiteUrl: link('Website'),
    supportContact: link('Support'),
    description: need('Description'),
    shortDescription: need('Short description'),
    features: need('Features').split('\n').map((l) => l.replace(/^- /, '').trim()).filter(Boolean),
    keywords: need('Search terms').split(',').map((k) => k.trim()).filter(Boolean),
    releaseNotes: news.slice(version.length + 2).trim(),
    // The first paragraph says where the text is entered; the rest is the text.
    notes: need('Notes for certification').split(/\n\n/).slice(1).join('\n\n').trim(),
  };
  for (const k of ['description', 'shortDescription', 'releaseNotes', 'notes']) {
    if (!out[k] || out[k].length > LIMITS[k]) throw new Error(`store/listing.md: ${k} has ${out[k].length} characters (1 to ${LIMITS[k]})`);
  }
  for (const k of ['features', 'keywords']) if (!out[k].length || out[k].length > LIMITS[k]) throw new Error(`store/listing.md: ${out[k].length} ${k} (1 to ${LIMITS[k]})`);
  if (out.features.some((f) => f.length > LIMITS.feature)) throw new Error('store/listing.md: a feature is too long');
  return out;
}

/** The listing is written in English; other languages, if ever added, are left alone. */
function applyListing(submission, { notes, ...texts }) {
  const languages = Object.keys(submission.listings || {}).filter((l) => /^en(-|$)/i.test(l));
  if (!languages.length) throw new Error('the draft has no English listing');
  for (const l of languages) Object.assign(submission.listings[l].baseListing, texts);
  submission.notesForCertification = notes;
  return languages;
}

async function main(mode) {
  const { TENANT_ID, CLIENT_ID, CLIENT_SECRET, APP_ID } = process.env;
  const { version } = require('../package.json');
  const texts = parseListing(fs.readFileSync(path.join(__dirname, '..', 'store', 'listing.md'), 'utf8'), version);
  const login = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET, resource: API }),
  });
  if (!login.ok) throw new Error(`sign-in failed (${login.status})`);
  const token = (await login.json()).access_token;
  const call = async (method, url, body) => {
    const r = await fetch(`${API}/v1.0/my/applications/${APP_ID}${url}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${url || '/'}: ${r.status} ${text.slice(0, 1500)}`);
    return text ? JSON.parse(text) : null;
  };

  const id = (await call('GET', '')).pendingApplicationSubmission?.id;
  if (!id) throw new Error('there is no draft submission');
  const draft = await call('GET', `/submissions/${id}`);
  if (draft.status !== 'PendingCommit') throw new Error(`the submission is ${draft.status}, not a draft`);
  const languages = applyListing(draft, texts);
  if (mode !== '--submit') await call('PUT', `/submissions/${id}`, draft);

  const saved = await call('GET', `/submissions/${id}`);
  const same = (a, b) => JSON.stringify(a).replace(/\\r\\n/g, '\\n') === JSON.stringify(b);
  for (const l of languages) for (const k of Object.keys(texts)) {
    if (k !== 'notes' && !same(saved.listings[l].baseListing[k], texts[k])) throw new Error(`the Store did not keep ${k} (${l})`);
  }
  const packages = saved.applicationPackages.filter((p) => p.fileStatus !== 'PendingDelete');
  console.log('Packages:', packages.map((p) => `${p.fileName} (${p.fileStatus})`).join(', '));
  if (packages.length !== 1 || !packages[0].fileName.includes(version)) throw new Error(`expected only the ${version} package`);
  console.log(`Listing checked: ${languages.join(', ')}; publishes: ${saved.targetPublishMode}; price: ${saved.pricing?.priceId}`);

  if (mode === '--draft') return;
  await call('POST', `/submissions/${id}/commit`);
  for (let i = 0; i < 40; i++) {
    const s = await call('GET', `/submissions/${id}/status`);
    console.log('Status:', s.status);
    if (/Failed|Canceled/.test(s.status)) throw new Error(JSON.stringify(s.statusDetails));
    if (s.status !== 'CommitStarted' && s.status !== 'PendingCommit') return;
    await new Promise((r) => setTimeout(r, 15000));
  }
  throw new Error('the Store did not confirm the submission in time');
}

module.exports = { parseListing, applyListing };
if (require.main === module) main(process.argv[2]).catch((e) => { console.error(`::error::${e.message}`); process.exitCode = 1; });
