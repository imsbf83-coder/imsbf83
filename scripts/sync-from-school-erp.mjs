#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SOURCE_REPO_URL =
  process.env.SCHOOL_ERP_REPO_URL || 'https://github.com/imsbf83-coder/school-erp.git';

const PROTECTED_SRC_FILES = new Set([
  'api/client.js',
  'index.css',
  'main.jsx',
  'vite-env.d.ts',
  'components/AppUpdateBanner.jsx',
  'components/Layout.jsx',
  'components/NotificationSettingsModal.jsx',
  'components/OfflineIndicator.jsx',
  'components/PWAInstallButton.jsx',
  'components/VersionCheckToast.jsx',
  'pages/Login.jsx',
  'utils/appUpdate.js',
  'utils/notifications.js',
  'utils/usePWAInstall.js',
]);

const PROTECTED_PUBLIC_PATHS = new Set([
  'apple-touch-icon.png',
  'manifest.webmanifest',
  'pwa-192x192.png',
  'pwa-512x512.png',
  'pwa-maskable-512x512.png',
  'school-logo.png',
]);

const PROTECTED_PUBLIC_PREFIXES = ['assets/aistudio/'];

const PROTECTED_BACKEND_SRC_FILES = new Set(['index.js', 'prismaClient.js']);

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function walkFiles(dir, baseDir = dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, baseDir));
    } else if (entry.isFile()) {
      results.push(toPosix(path.relative(baseDir, full)));
    }
  }
  return results;
}

function pruneEmptyDirs(dir, rootDir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      pruneEmptyDirs(path.join(dir, entry.name), rootDir);
    }
  }
  if (path.resolve(dir) !== path.resolve(rootDir)) {
    const remaining = fs.readdirSync(dir);
    if (remaining.length === 0) {
      fs.rmdirSync(dir);
    }
  }
}

function writeIfChanged(targetPath, contentBuffer) {
  const next = Buffer.isBuffer(contentBuffer)
    ? contentBuffer
    : Buffer.from(contentBuffer, 'utf8');
  if (fs.existsSync(targetPath)) {
    const prev = fs.readFileSync(targetPath);
    if (prev.equals(next)) return false;
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, next);
  return true;
}

function syncDirectory(srcDir, destDir, isProtected) {
  const changes = [];
  if (!fs.existsSync(srcDir)) return changes;

  const srcFiles = walkFiles(srcDir);
  const srcSet = new Set(srcFiles);

  for (const rel of srcFiles) {
    if (isProtected(rel)) continue;
    const srcFile = path.join(srcDir, rel);
    const destFile = path.join(destDir, rel);
    const content = fs.readFileSync(srcFile);
    if (writeIfChanged(destFile, content)) {
      changes.push(`updated ${toPosix(path.relative(ROOT_DIR, destFile))}`);
    }
  }

  const destFiles = walkFiles(destDir);
  for (const rel of destFiles) {
    if (isProtected(rel)) continue;
    if (!srcSet.has(rel)) {
      const destFile = path.join(destDir, rel);
      fs.unlinkSync(destFile);
      changes.push(`deleted ${toPosix(path.relative(ROOT_DIR, destFile))}`);
    }
  }

  pruneEmptyDirs(destDir, destDir);
  return changes;
}

function mergeLayoutModules(srcLayoutPath, destLayoutPath) {
  if (!fs.existsSync(srcLayoutPath) || !fs.existsSync(destLayoutPath)) return false;
  const srcText = fs.readFileSync(srcLayoutPath, 'utf8');
  const destText = fs.readFileSync(destLayoutPath, 'utf8');

  const modulesRegex = /const modules = \[[\s\S]*?\];/;
  const srcMatch = srcText.match(modulesRegex);
  const destMatch = destText.match(modulesRegex);
  if (!srcMatch || !destMatch || srcMatch[0] === destMatch[0]) return false;

  const updated = destText.replace(modulesRegex, srcMatch[0]);
  return writeIfChanged(destLayoutPath, updated);
}

function mergeLoginWithCrest(srcLoginPath, destLoginPath) {
  if (!fs.existsSync(srcLoginPath)) return false;
  let content = fs.readFileSync(srcLoginPath, 'utf8');

  if (!content.includes("from '../config/schoolInfo'")) {
    content = content.replace(
      /(import\s+\{\s*useAuth\s*\}\s+from\s+['"]\.\.\/context\/AuthContext['"];?\r?\n)/,
      `$1import { SCHOOL_INFO } from '../config/schoolInfo';\n`
    );
  }

  if (!content.includes('SCHOOL_INFO.logo')) {
    content = content.replace(
      /(<p className="font-display text-paper text-3xl">The Register<\/p>)/,
      `<img\n            src={SCHOOL_INFO.logo}\n            alt={SCHOOL_INFO.name}\n            className="w-16 h-16 mx-auto mb-3 rounded-full bg-white p-0.5 object-contain shadow-md"\n          />\n          $1`
    );
  }

  return writeIfChanged(destLoginPath, content);
}

function syncFrontendDependencies(srcPkgPath, destPkgPath) {
  if (!fs.existsSync(srcPkgPath) || !fs.existsSync(destPkgPath)) return [];
  const srcPkg = JSON.parse(fs.readFileSync(srcPkgPath, 'utf8'));
  const destPkg = JSON.parse(fs.readFileSync(destPkgPath, 'utf8'));

  const added = [];
  const srcDeps = srcPkg.dependencies || {};
  destPkg.dependencies = destPkg.dependencies || {};
  const destDevDeps = destPkg.devDependencies || {};

  for (const [name, version] of Object.entries(srcDeps)) {
    if (!(name in destPkg.dependencies) && !(name in destDevDeps)) {
      destPkg.dependencies[name] = version;
      added.push(`${name}@${version}`);
    }
  }

  if (added.length > 0) {
    const sorted = {};
    for (const key of Object.keys(destPkg.dependencies).sort()) {
      sorted[key] = destPkg.dependencies[key];
    }
    destPkg.dependencies = sorted;
    writeIfChanged(destPkgPath, `${JSON.stringify(destPkg, null, 2)}\n`);
  }
  return added;
}

function syncPrismaSchemaStubs(srcSchemaPath, destPrismaClientPath) {
  if (!fs.existsSync(srcSchemaPath) || !fs.existsSync(destPrismaClientPath)) return [];
  const schemaText = fs.readFileSync(srcSchemaPath, 'utf8');
  let clientText = fs.readFileSync(destPrismaClientPath, 'utf8');

  const modelRegex = /^model\s+([A-Za-z0-9_]+)\s*\{/gm;
  const added = [];
  let match;
  while ((match = modelRegex.exec(schemaText)) !== null) {
    const pascal = match[1];
    const camel = pascal.charAt(0).toLowerCase() + pascal.slice(1);
    const keyPattern = new RegExp(`^\\s{2}${camel}:\\s*\\{`, 'm');
    if (!keyPattern.test(clientText)) {
      const stub =
        `  ${camel}: {\n` +
        `    defaults: { createdAt: () => new Date(), updatedAt: () => new Date() },\n` +
        `    uniques: [['id']],\n` +
        `    relations: {},\n` +
        `  },\n};`;
      const endMarker = '\n};\n\nconst DATE_FIELDS';
      if (clientText.includes(endMarker)) {
        clientText = clientText.replace(endMarker, `\n${stub.replace(/\n\};$/, '')}\n};\n\nconst DATE_FIELDS`);
        added.push(camel);
      }
    }
  }

  if (added.length > 0) {
    writeIfChanged(destPrismaClientPath, clientText);
  }
  return added;
}

function parseArgs(argv) {
  const opts = { sourceDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--source' && argv[i + 1]) {
      opts.sourceDir = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return opts;
}

function setGitHubOutput(key, value) {
  const outPath = process.env.GITHUB_OUTPUT;
  if (!outPath) return;
  fs.appendFileSync(outPath, `${key}=${String(value).replace(/[\r\n]+/g, ' ')}\n`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let tempCloneDir = null;
  let sourceDir = opts.sourceDir;

  try {
    if (!sourceDir) {
      tempCloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'school-erp-sync-'));
      execFileSync(
        'git',
        ['clone', '--depth', '1', SOURCE_REPO_URL, tempCloneDir],
        { stdio: 'pipe' }
      );
      sourceDir = tempCloneDir;
    }

    const sourceSha = execFileSync(
      'git',
      ['-C', sourceDir, 'rev-parse', '--short', 'HEAD'],
      { encoding: 'utf8' }
    ).trim();
    const sourceSubject = execFileSync(
      'git',
      ['-C', sourceDir, 'log', '-1', '--pretty=%s'],
      { encoding: 'utf8' }
    ).trim();

    const changes = [];

    // 1. Frontend src sync
    changes.push(
      ...syncDirectory(
        path.join(sourceDir, 'frontend', 'src'),
        path.join(ROOT_DIR, 'src'),
        (rel) => PROTECTED_SRC_FILES.has(rel)
      )
    );

    // 2. Smart merges for Layout.jsx (modules sidebar list) and Login.jsx (crest wrapper)
    if (
      mergeLayoutModules(
        path.join(sourceDir, 'frontend', 'src', 'components', 'Layout.jsx'),
        path.join(ROOT_DIR, 'src', 'components', 'Layout.jsx')
      )
    ) {
      changes.push('updated src/components/Layout.jsx (sidebar modules)');
    }

    if (
      mergeLoginWithCrest(
        path.join(sourceDir, 'frontend', 'src', 'pages', 'Login.jsx'),
        path.join(ROOT_DIR, 'src', 'pages', 'Login.jsx')
      )
    ) {
      changes.push('updated src/pages/Login.jsx');
    }

    // 3. Frontend public assets sync
    changes.push(
      ...syncDirectory(
        path.join(sourceDir, 'frontend', 'public'),
        path.join(ROOT_DIR, 'public'),
        (rel) =>
          PROTECTED_PUBLIC_PATHS.has(rel) ||
          PROTECTED_PUBLIC_PREFIXES.some((prefix) => rel.startsWith(prefix))
      )
    );

    // 4. Backend src sync
    changes.push(
      ...syncDirectory(
        path.join(sourceDir, 'backend', 'src'),
        path.join(ROOT_DIR, 'backend', 'src'),
        (rel) => PROTECTED_BACKEND_SRC_FILES.has(rel)
      )
    );

    // 5. Missing frontend dependencies & Prisma model stubs
    const addedDeps = syncFrontendDependencies(
      path.join(sourceDir, 'frontend', 'package.json'),
      path.join(ROOT_DIR, 'package.json')
    );
    for (const dep of addedDeps) {
      changes.push(`added package.json dependency ${dep}`);
    }

    const addedModels = syncPrismaSchemaStubs(
      path.join(sourceDir, 'backend', 'prisma', 'schema.prisma'),
      path.join(ROOT_DIR, 'backend', 'src', 'prismaClient.js')
    );
    for (const model of addedModels) {
      changes.push(`added prismaClient.js model ${model}`);
    }

    if (changes.length > 0) {
      const markerPath = path.join(ROOT_DIR, '.school-erp-sync.json');
      writeIfChanged(
        markerPath,
        `${JSON.stringify(
          {
            sourceRepo: 'imsbf83-coder/school-erp',
            lastSyncedSha: sourceSha,
            lastCommitMessage: sourceSubject,
            syncedAt: new Date().toISOString(),
          },
          null,
          2
        )}\n`
      );
    }

    console.log(`Source school-erp @ ${sourceSha}: "${sourceSubject}"`);
    if (changes.length === 0) {
      console.log('Already up to date. No file changes needed.');
    } else {
      console.log(`Applied ${changes.length} change(s):`);
      for (const c of changes) {
        console.log(`  - ${c}`);
      }
    }

    setGitHubOutput('has_changes', changes.length > 0 ? 'true' : 'false');
    setGitHubOutput('source_sha', sourceSha);
    setGitHubOutput('source_subject', sourceSubject);
  } finally {
    if (tempCloneDir && fs.existsSync(tempCloneDir)) {
      fs.rmSync(tempCloneDir, { recursive: true, force: true });
    }
  }
}

main();
