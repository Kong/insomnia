// Checks the design records in docs/design/ (see docs/design/README.md).
//
//   node scripts/design-docs/check.mjs                              static checks; exit 1 on errors
//   node scripts/design-docs/check.mjs --write-index                regenerate the index in docs/design/README.md
//   node scripts/design-docs/check.mjs --base develop               static checks + reminders for the changes since develop
//   node scripts/design-docs/check.mjs --changed-files <file>       static checks + reminders for a list of changed files
//
// --changed-files takes one change per line, in `git diff --name-status` format: `A<TAB>path`, `M<TAB>path`,
// `D<TAB>path` or `R<score><TAB>old<TAB>new`. --report <file> also writes the reminders as Markdown (for the PR
// comment), and --link-base <url> turns record paths in that report into links.
//
// Reminders never change the exit code. Deliberately dependency-free: the CI job that runs this has no node_modules.
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const designDir = 'docs/design';
const readmePath = `${designDir}/README.md`;
const templatePath = `${designDir}/_template.md`;

const STATUSES = ['proposed', 'active', 'deprecated', 'rejected'];
const FRONTMATTER_FIELDS = {
  title: { type: 'string', required: true },
  status: { type: 'string', required: true },
  owners: { type: 'list', required: true },
  paths: { type: 'list', required: true },
  related: { type: 'list', required: false },
  tickets: { type: 'list', required: false },
  last_verified: { type: 'string', required: true },
};
// New files here are cross-module contracts (IPC handlers, persisted models). A new one that no record covers gets a
// reminder. Kept short on purpose: every directory added here adds noise to unrelated PRs.
const CONTRACT_DIRS = ['packages/insomnia/src/main/ipc/', 'packages/insomnia-data/src/models/'];
const TEST_FILE = /(^|\/)__tests__\/|\.test\.[cm]?[jt]sx?$/;
const INDEX_START = '<!-- index:start -->';
const INDEX_END = '<!-- index:end -->';
const REPORT_MARKER = '<!-- design-docs-report -->';

const { values: args } = parseArgs({
  options: {
    'write-index': { type: 'boolean', default: false },
    'base': { type: 'string' },
    'changed-files': { type: 'string' },
    'report': { type: 'string' },
    'link-base': { type: 'string' },
  },
});

const toPosix = p => p.split(path.sep).join('/');
const abs = p => path.join(repoRoot, p);
const read = p => readFileSync(abs(p), 'utf8');
const isFile = p => existsSync(abs(p)) && statSync(abs(p)).isFile();

// ---------------------------------------------------------------------------------------------------------------------
// Markdown helpers

// Blank out HTML comments and fenced code blocks, keeping line breaks so line numbers stay correct. Headings, paths and
// links inside them are not part of the record (template guidance, code samples).
const stripCommentsAndFences = text =>
  text
    .replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\n]/g, ''))
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, match => match.replace(/[^\n]/g, ''));

const headings = (text, level) => {
  const prefix = `${'#'.repeat(level)} `;
  return stripCommentsAndFences(text)
    .split('\n')
    .filter(line => line.startsWith(prefix))
    .map(line => line.slice(prefix.length).trim());
};

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// ---------------------------------------------------------------------------------------------------------------------
// Frontmatter: a small YAML subset, enough for the template. `key: value`, `key: [a, b]` and `key:` followed by
// `  - item` lines, with `#` comments. Anything else is an error rather than a guess.

const unquote = value => value.replace(/^(['"])(.*)\1$/, '$2');
const stripComment = value => value.replace(/\s+#.*$/, '').trim();

const parseFrontmatter = text => {
  const match = text.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  if (!match) {
    return { error: 'missing frontmatter (the file must start with a --- block)' };
  }
  const data = {};
  const errors = [];
  let currentList = null;
  match[1].split('\n').forEach((rawLine, i) => {
    const line = rawLine.replace(/\s+$/, '');
    const lineNo = i + 2;
    if (!line.trim() || line.trim().startsWith('#')) {
      return;
    }
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item) {
      if (!currentList) {
        errors.push(`line ${lineNo}: list item without a key`);
        return;
      }
      data[currentList].push(unquote(stripComment(item[1])));
      return;
    }
    const pair = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (!pair) {
      errors.push(`line ${lineNo}: unsupported syntax "${line.trim()}"`);
      return;
    }
    const [, key, rest] = pair;
    const value = stripComment(rest);
    currentList = null;
    if (value === '') {
      data[key] = [];
      currentList = key;
    } else if (value.startsWith('[')) {
      if (!value.endsWith(']')) {
        errors.push(`line ${lineNo}: unterminated list for "${key}"`);
        return;
      }
      const inner = value.slice(1, -1).trim();
      data[key] = inner ? inner.split(',').map(entry => unquote(entry.trim())) : [];
    } else {
      data[key] = unquote(value);
    }
  });
  return errors.length > 0 ? { error: errors.join('; ') } : { data, body: text.slice(match[0].length) };
};

// ---------------------------------------------------------------------------------------------------------------------
// Load records

const listDomains = () =>
  readdirSync(abs(designDir), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('_'))
    .map(entry => entry.name)
    .sort();

const errors = [];
const addError = (file, message, line) => errors.push({ file, message, line });

const loadRecords = () => {
  const records = [];
  for (const file of readdirSync(abs(designDir), { recursive: true }).map(toPosix).sort()) {
    const repoPath = `${designDir}/${file}`;
    if (!file.endsWith('.md') || !isFile(repoPath)) {
      continue;
    }
    const segments = file.split('/');
    if (segments.some(segment => segment.startsWith('_'))) {
      continue;
    }
    if (segments.length === 1) {
      if (file !== 'README.md') {
        addError(repoPath, `records belong in a domain subdirectory (${designDir}/{domain}/{capability}.md)`);
      }
      continue;
    }
    if (segments.length > 2) {
      addError(repoPath, `records must be exactly one level deep (${designDir}/{domain}/{capability}.md)`);
      continue;
    }
    const text = read(repoPath);
    const { data, body, error } = parseFrontmatter(text);
    if (error) {
      addError(repoPath, `frontmatter: ${error}`);
      continue;
    }
    records.push({ path: repoPath, rel: file, domain: segments[0], text, body, data });
  }
  return records;
};

// ---------------------------------------------------------------------------------------------------------------------
// Static checks

const isDateString = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
// A glob may pick files by name (`dir/field-encryption*.ts`). It covers a whole directory when it recurses (`**`) or
// when its file name is only wildcards and an extension (`dir/*`, `dir/*.ts`, `dir/*.{ts,tsx}`).
const isWholeDirectoryPattern = pattern => {
  if (pattern.endsWith('/') || pattern.includes('**')) {
    return true;
  }
  const literalName = pattern
    .split('/')
    .at(-1)
    .replace(/\{[^}]*\}|\[[^\]]*\]|[*?]/g, '');
  return /^(\.[\w-]+)*\.?$/.test(literalName);
};
const hasGlobChars = pattern => /[*?[\]{}]/.test(pattern);

const matchingFiles = pattern => {
  if (!hasGlobChars(pattern)) {
    return isFile(pattern) ? [pattern] : [];
  }
  return globSync(pattern, { cwd: repoRoot, exclude: name => path.basename(String(name)) === 'node_modules' })
    .map(toPosix)
    .filter(isFile);
};

const checkFrontmatter = record => {
  const { data, path: file } = record;
  for (const [key, spec] of Object.entries(FRONTMATTER_FIELDS)) {
    const value = data[key];
    if (value === undefined) {
      if (spec.required) {
        addError(file, `frontmatter: missing "${key}"`);
      }
      continue;
    }
    if (spec.type === 'list' && !Array.isArray(value)) {
      addError(file, `frontmatter: "${key}" must be a list`);
    } else if (spec.type === 'string' && (typeof value !== 'string' || !value)) {
      addError(file, `frontmatter: "${key}" must be a non-empty value`);
    }
  }
  for (const key of Object.keys(data)) {
    if (!FRONTMATTER_FIELDS[key]) {
      addError(file, `frontmatter: unknown field "${key}"`);
    }
  }
  if (typeof data.status === 'string' && !STATUSES.includes(data.status)) {
    addError(file, `frontmatter: status must be one of ${STATUSES.join(', ')}, got "${data.status}"`);
  }
  if (typeof data.last_verified === 'string' && !isDateString(data.last_verified)) {
    addError(file, `frontmatter: last_verified must be a date (YYYY-MM-DD), got "${data.last_verified}"`);
  }
  if (Array.isArray(data.owners) && (data.owners.length === 0 || data.owners.includes('github-handle'))) {
    addError(file, 'frontmatter: owners must list at least one real GitHub handle');
  }
  for (const related of Array.isArray(data.related) ? data.related : []) {
    if (!isFile(`${designDir}/${related}`)) {
      addError(file, `frontmatter: related record "${related}" does not exist (paths are relative to ${designDir}/)`);
    }
  }
  const paths = Array.isArray(data.paths) ? data.paths : [];
  for (const pattern of paths) {
    if (isWholeDirectoryPattern(pattern) || (!hasGlobChars(pattern) && existsSync(abs(pattern)) && !isFile(pattern))) {
      addError(file, `frontmatter: paths must list boundary files, not a whole directory: "${pattern}"`);
    } else if (data.status === 'active' && matchingFiles(pattern).length === 0) {
      addError(file, `frontmatter: path "${pattern}" matches no file (renamed or deleted?)`);
    }
  }
  if (data.status === 'active' && paths.length === 0) {
    addError(file, 'frontmatter: an active record must list its boundary files in "paths"');
  }
};

const checkSections = (record, templateSections) => {
  const sections = headings(record.body, 2);
  if (sections.join('\n') !== templateSections.join('\n')) {
    addError(
      record.path,
      `sections must be exactly the template's, in order: ${templateSections.map(s => `"## ${s}"`).join(', ')}. ` +
        `Found: ${sections.length > 0 ? sections.map(s => `"## ${s}"`).join(', ') : 'none'}`,
    );
  }
  if (record.data.status !== 'proposed' && headings(record.body, 3).includes('Open questions')) {
    addError(record.path, 'Open questions are allowed only while the status is proposed');
  }
};

// Inline code that names a repository path (its first segment is a top-level entry of the repo) must exist. Only for
// active records: a proposed record names files that do not exist yet, a deprecated one files that are gone.
const checkInlinePaths = (record, topLevel) => {
  const text = stripCommentsAndFences(record.text);
  for (const match of text.matchAll(/`([^`\s]+)`/g)) {
    const candidate = match[1].replace(/#.*$/, '').replace(/\/$/, '');
    if (!candidate.includes('/') || !topLevel.has(candidate.split('/')[0]) || /[*?{}<>[\]]|\.\.\./.test(candidate)) {
      continue;
    }
    if (!existsSync(abs(candidate))) {
      addError(record.path, `path \`${candidate}\` does not exist`, lineOf(text, match.index));
    }
  }
};

const checkLineLinks = (file, text) => {
  // Inline code is skipped, so the rule itself can be written down
  const stripped = stripCommentsAndFences(text).replace(/`[^`\n]*`/g, match => ' '.repeat(match.length));
  for (const match of stripped.matchAll(/#L\d+/g)) {
    addError(
      file,
      'line-number links (#L123) go stale; link the file and name the symbol instead',
      lineOf(stripped, match.index),
    );
  }
};

// The template's guidance lives in HTML comments that must be deleted once a section is written. Comments inside code
// fences are code samples, not leftovers.
const checkLeftoverComments = record => {
  const text = record.text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, match => match.replace(/[^\n]/g, ''));
  for (const match of text.matchAll(/<!--/g)) {
    addError(
      record.path,
      'HTML comment left in the record; delete the template guidance once the section is written',
      lineOf(text, match.index),
    );
  }
};

// Each domain subdirectory needs a node with the same id on the subsystem map; platform only needs a link.
const checkMap = (readme, domains) => {
  const section = readme.split(/^## /m).find(part => part.startsWith('Subsystem map'));
  const diagram = section?.match(/```mermaid\n([\s\S]*?)```/)?.[1];
  if (!diagram) {
    addError(readmePath, 'the "Subsystem map" section must contain a mermaid diagram');
    return;
  }
  const nodes = new Set([...diagram.matchAll(/(?:^|[\s>|&-])([A-Za-z][\w-]*)\s*[[({]/gm)].map(match => match[1]));
  for (const domain of domains) {
    if (domain === 'platform') {
      if (!readme.includes('](platform/')) {
        addError(readmePath, 'the platform domain needs a link to platform/ next to the subsystem map');
      }
    } else if (!nodes.has(domain)) {
      addError(
        readmePath,
        `domain "${domain}" (${designDir}/${domain}/) has no node with that id on the subsystem map`,
      );
    }
  }
};

// ---------------------------------------------------------------------------------------------------------------------
// Index

const renderIndex = records => {
  if (records.length === 0) {
    return 'No design records yet.';
  }
  const byDomain = Map.groupBy(records, record => record.domain);
  return [...byDomain]
    .map(([domain, domainRecords]) =>
      [
        `- \`${domain}\``,
        ...domainRecords.map(
          ({ rel, data }) => `  - [${data.title}](${rel}) (\`${data.status}\`, verified ${data.last_verified})`,
        ),
      ].join('\n'),
    )
    .join('\n');
};

const replaceIndex = (readme, index) => {
  const start = readme.indexOf(INDEX_START);
  const end = readme.indexOf(INDEX_END);
  if (start === -1 || end === -1 || end < start) {
    return null;
  }
  return `${readme.slice(0, start + INDEX_START.length)}\n\n${index}\n\n${readme.slice(end)}`;
};

// ---------------------------------------------------------------------------------------------------------------------
// Reminders

const parseChanges = text =>
  text
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [status, ...files] = line.split('\t');
      const kind = status[0];
      return { kind, path: files.at(-1), previousPath: kind === 'R' ? files[0] : undefined };
    });

const gitChangesSince = base => {
  const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: repoRoot, encoding: 'utf8' });
  let mergeBase;
  try {
    mergeBase = execFileSync('git', ['merge-base', base, 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    console.error(
      `Design records: no merge base between '${base}' and HEAD. Run 'git fetch origin' and pass an existing branch, for example --base origin/develop.`,
    );
    process.exit(1);
  }
  // Against the merge base, including uncommitted changes, so the check sees what the PR will contain
  const tracked = git('diff', '--name-status', '-M', mergeBase);
  const untracked = git('ls-files', '--others', '--exclude-standard')
    .split('\n')
    .filter(Boolean)
    .map(file => `A\t${file}`)
    .join('\n');
  return parseChanges(`${tracked}\n${untracked}`);
};

const computeReminders = (records, changes) => {
  const touched = new Set(changes.flatMap(change => [change.path, change.previousPath].filter(Boolean)));
  const matchesAny = (file, patterns) => patterns.some(pattern => path.matchesGlob(file, pattern));
  const drift = records
    .filter(record => record.data.status === 'active' && !touched.has(record.path))
    .map(record => ({
      record,
      files: [...touched].filter(file => matchesAny(file, record.data.paths ?? [])).sort(),
    }))
    .filter(({ files }) => files.length > 0);
  const allPatterns = records.flatMap(record => record.data.paths ?? []);
  const gaps = changes
    .filter(change => change.kind === 'A')
    .map(change => change.path)
    .filter(file => CONTRACT_DIRS.some(dir => file.startsWith(dir)) && !TEST_FILE.test(file))
    .filter(file => !matchesAny(file, allPatterns))
    .sort();
  return { drift, gaps };
};

const renderReminders = ({ drift, gaps }, linkBase) => {
  if (drift.length === 0 && gaps.length === 0) {
    return '';
  }
  const recordLink = record => (linkBase ? `[\`${record.path}\`](${linkBase}${record.path})` : `\`${record.path}\``);
  const parts = [REPORT_MARKER, '## Design records', ''];
  if (drift.length > 0) {
    parts.push(
      '### Records to review',
      '',
      'This PR changes boundary files of these records but not the records themselves. If the change has architectural significance (see `docs/design/README.md`), update the record in this PR.',
      '',
      ...drift.map(({ record, files }) => `- ${recordLink(record)}: ${files.map(file => `\`${file}\``).join(', ')}`),
      '',
    );
  }
  if (gaps.length > 0) {
    parts.push(
      '### New contract files without a record',
      '',
      'These new files are in contract directories and no record covers them. Check whether the change needs a record (see "When to write a record").',
      '',
      ...gaps.map(file => `- \`${file}\``),
      '',
    );
  }
  parts.push(
    'If the change has no architectural significance, nothing needs to be done. This comment never blocks the PR, and it is removed once nothing above applies.',
  );
  return `${parts.join('\n')}\n`;
};

// ---------------------------------------------------------------------------------------------------------------------
// Main

const domains = listDomains();
const records = loadRecords();
const readme = read(readmePath);
const templateSections = headings(parseFrontmatter(read(templatePath)).body ?? '', 2);
const topLevel = new Set(readdirSync(repoRoot).filter(name => name !== 'node_modules'));

if (args['write-index']) {
  const updated = replaceIndex(readme, renderIndex(records));
  if (updated === null) {
    console.error(`${readmePath} is missing the ${INDEX_START} / ${INDEX_END} markers`);
    process.exit(1);
  }
  writeFileSync(abs(readmePath), updated);
  console.log(`Updated the index in ${readmePath} (${records.length} records)`);
  process.exit(0);
}

for (const record of records) {
  checkFrontmatter(record);
  checkSections(record, templateSections);
  checkLeftoverComments(record);
  if (record.data.status === 'active') {
    checkInlinePaths(record, topLevel);
  }
}
for (const file of [readmePath, ...records.map(record => record.path)]) {
  checkLineLinks(file, read(file));
}
checkMap(readme, domains);
const expectedReadme = replaceIndex(readme, renderIndex(records));
if (expectedReadme === null) {
  addError(readmePath, `missing the ${INDEX_START} / ${INDEX_END} markers`);
} else if (expectedReadme !== readme) {
  addError(readmePath, "the index is out of date. Run 'npm run docs:design:index' and commit the result");
}

if (args.base || args['changed-files']) {
  const changes = args.base ? gitChangesSince(args.base) : parseChanges(readFileSync(args['changed-files'], 'utf8'));
  const report = renderReminders(computeReminders(records, changes), args['link-base']);
  if (args.report) {
    writeFileSync(args.report, report);
  }
  console.log(report || 'Design records: no reminders for these changes.');
}

if (errors.length > 0) {
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  for (const { file, message, line } of errors) {
    console.error(
      inActions
        ? `::error file=${file}${line ? `,line=${line}` : ''}::${message}`
        : `${file}${line ? `:${line}` : ''}: ${message}`,
    );
  }
  console.error(`\nDesign records: ${errors.length} error(s). See ${readmePath} for the rules.`);
  process.exit(1);
}
console.log(`Design records: ${records.length} record(s) checked, no errors.`);
