/**
 * The cookie jar through the Git Sync project db↔fs paths (INS-4698).
 *
 * Lives in its own file because `repo-file-watcher.test.ts` module-mocks `common/insomnia-v5`,
 * and these tests need the real import/export.
 *
 * Cookies set by responses (eg. session tokens) used to be exported into the collection file,
 * so sending a request marked the file as changed and could commit the cookie values.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { Cookie } from 'insomnia-data';
import { services } from 'insomnia-data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { database as db } from '../../../common/database';
import { RepoFileWatcherRegistry } from '../repo-file-watcher';

const REPO_ID = 'git_repo_cookies';
const PROJECT_ID = 'proj_cookies';
const WORKSPACE_ID = 'wrk_cookies';
const YAML_PATH = 'insomnia.wrk_cookies.yaml';

const sessionCookie = (value: string): Cookie => ({
  id: 'cookie_session',
  key: 'session',
  value,
  domain: 'localhost',
  path: '/',
  secure: false,
  httpOnly: true,
  expires: null,
  source: 'response',
});

const collectionYaml = ({
  requestName = 'Login',
  cookieJar,
}: { requestName?: string; cookieJar?: { id: string; cookieValue: string } } = {}) => `type: collection.insomnia.rest/5.0
schema_version: "5.1"
name: Cookie Collection
meta:
  id: ${WORKSPACE_ID}
  created: 1000
  modified: 1000
collection:
  - url: http://localhost:4010/login
    name: ${requestName}
    meta:
      id: req_login
      created: 1000
      modified: 1000
      sortKey: 1
    method: GET
${
  cookieJar
    ? `cookieJar:
  name: Default Jar
  meta:
    id: ${cookieJar.id}
    created: 1000
    modified: 1000
  cookies:
    - key: session
      value: ${cookieJar.cookieValue}
      domain: localhost
      path: /
      httpOnly: true
      hostOnly: true
      id: cookie_session
`
    : ''
}environments:
  name: Base Environment
  meta:
    id: env_cookies
    created: 1000
    modified: 1000
    isPrivate: false
`;

describe('RepoFileWatcher keeps the cookie jar out of Git Sync files', () => {
  let repoDir: string;
  let registry: RepoFileWatcherRegistry;
  let absPath: string;

  const readFile = () => fs.promises.readFile(absPath, 'utf8');

  const setLocalCookie = async (value: string) => {
    const jar = await services.cookieJar.getOrCreateForParentId(WORKSPACE_ID);
    return services.cookieJar.update(jar, { cookies: [sessionCookie(value)] });
  };

  beforeEach(async () => {
    await db.init({ inMemoryOnly: true }, true);
    await services.project.create({ _id: PROJECT_ID, name: 'Cookie Project' });
    repoDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'insomnia-repo-watcher-cookies-'));
    absPath = path.join(repoDir, YAML_PATH);
    registry = new RepoFileWatcherRegistry({ onDbSynced: vi.fn(), onProblemsChanged: vi.fn() });
  });

  afterEach(async () => {
    registry.stopAll();
    await fs.promises.rm(repoDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  // What sending a request does: the response cookie lands in the jar, then git status rebuilds the file
  it('does not change the file when a response stores a cookie', async () => {
    await fs.promises.writeFile(absPath, collectionYaml(), 'utf8');
    await registry.startWatcher(REPO_ID, repoDir, PROJECT_ID);
    await registry.flushNow(REPO_ID);
    const before = await readFile();

    await setLocalCookie('s3cr3t-session-token');
    await registry.flushNow(REPO_ID);

    const after = await readFile();
    expect(after).toBe(before);
    expect(after).not.toContain('cookieJar');
    expect(after).not.toContain('s3cr3t-session-token');
  });

  it('keeps local cookies when a pulled file has no cookie jar', async () => {
    await fs.promises.writeFile(absPath, collectionYaml(), 'utf8');
    await registry.startWatcher(REPO_ID, repoDir, PROJECT_ID);
    await setLocalCookie('local-token');

    await fs.promises.writeFile(absPath, collectionYaml({ requestName: 'Login renamed' }), 'utf8');
    await registry.importAllFiles(REPO_ID);

    // Proves the import actually ran
    await expect(services.request.getById('req_login')).resolves.toMatchObject({ name: 'Login renamed' });
    const jar = await services.cookieJar.getOrCreateForParentId(WORKSPACE_ID);
    expect(jar.cookies).toMatchObject([{ key: 'session', value: 'local-token' }]);
  });

  // Files committed by older versions still contain a cookie jar
  it('ignores the cookie jar of a legacy file and drops it on the next write', async () => {
    await fs.promises.writeFile(absPath, collectionYaml(), 'utf8');
    await registry.startWatcher(REPO_ID, repoDir, PROJECT_ID);
    const localJar = await setLocalCookie('local-token');

    await fs.promises.writeFile(
      absPath,
      collectionYaml({ requestName: 'Login renamed', cookieJar: { id: localJar._id, cookieValue: 'stale-committed-token' } }),
      'utf8',
    );
    await registry.importAllFiles(REPO_ID);

    await expect(services.request.getById('req_login')).resolves.toMatchObject({ name: 'Login renamed' });
    const jar = await services.cookieJar.getOrCreateForParentId(WORKSPACE_ID);
    expect(jar.cookies).toMatchObject([{ key: 'session', value: 'local-token' }]);

    await registry.flushNow(REPO_ID);
    const written = await readFile();
    expect(written).not.toContain('cookieJar');
    expect(written).not.toContain('stale-committed-token');
  });
});
