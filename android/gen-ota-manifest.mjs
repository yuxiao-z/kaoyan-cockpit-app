import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const EXCLUDED_FILES = new Set([
  '.nojekyll',
  'ota-manifest.json',
  '28kaoyan-cockpit.apk',
  'docs/05_shiep_2027_catalog.pdf',
  'docs/2020_101_politics.pdf',
  'docs/2020_201_english1.pdf',
  'docs/2020_201_english1_ans.pdf',
  'docs/2020_301_math1.pdf',
]);

function readVersionInfo() {
  const verPath = path.join(__dirname, 'version.json');
  const raw = JSON.parse(fs.readFileSync(verPath, 'utf8'));
  const versionName = String(raw.versionName || '3.2.0');
  const baseVersionCode = Number(raw.baseVersionCode) || 100;
  const runNumber = Number(process.env.GITHUB_RUN_NUMBER) || 0;
  const build = Number(process.env.VERSION_CODE) || (baseVersionCode + runNumber);
  return { versionName, build };
}

function getCommitShort() {
  const envSha = (process.env.GITHUB_SHA || '').trim();
  if (envSha) return envSha.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { cwd: path.dirname(__dirname), stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch (_) {
    return 'local';
  }
}

function walkFiles(rootDir, curDir, out) {
  const entries = fs.readdirSync(curDir, { withFileTypes: true });
  for (const ent of entries) {
    const abs = path.join(curDir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(rootDir, abs, out);
    } else if (ent.isFile()) {
      const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
      if (EXCLUDED_FILES.has(rel)) continue;
      out.push({ rel, abs });
    }
  }
}

export function generateOtaManifest(siteDir, outPath) {
  const resolvedSite = path.resolve(siteDir);
  if (!fs.existsSync(resolvedSite) || !fs.statSync(resolvedSite).isDirectory()) {
    throw new Error(`Site directory not found: ${resolvedSite}`);
  }
  const { versionName, build } = readVersionInfo();
  const list = [];
  walkFiles(resolvedSite, resolvedSite, list);
  list.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const files = {};
  for (const item of list) {
    const buf = fs.readFileSync(item.abs);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    files[item.rel] = {
      sha256,
      size: buf.length,
    };
  }

  const manifest = {
    version: versionName,
    build,
    commit: getCommitShort(),
    generatedAt: new Date().toISOString(),
    files,
  };

  const targetOut = outPath ? path.resolve(outPath) : path.join(resolvedSite, 'ota-manifest.json');
  fs.mkdirSync(path.dirname(targetOut), { recursive: true });
  fs.writeFileSync(targetOut, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const siteDir = process.argv[2];
  const outPath = process.argv[3];
  if (!siteDir) {
    console.error('Usage: node android/gen-ota-manifest.mjs <siteDir> [outPath]');
    process.exit(1);
  }
  const manifest = generateOtaManifest(siteDir, outPath);
  console.log(`Generated OTA manifest: v${manifest.version} (build ${manifest.build}), ${Object.keys(manifest.files).length} files.`);
}
