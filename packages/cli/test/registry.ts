import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

/** An npm registry on this computer, for one package. Everything else about npm is real. */
export async function registry(folder: string, name: string) {
  const versions = new Map<string, { file: Buffer; manifest: object }>();
  const server = createServer((request, response) => {
    const { port } = server.address() as AddressInfo;
    const path = decodeURIComponent(request.url!);
    const file = versions.get(/^\/file\/(.+)\.tgz$/.exec(path)?.[1] ?? '')?.file;
    if (file) return void response.end(file);
    if (path !== `/${name}` || !versions.size) return void response.writeHead(404).end('{}');
    const all = Object.fromEntries([...versions].map(([version, { file, manifest }]) => [version, {
      ...manifest, dist: { tarball: `http://127.0.0.1:${port}/file/${version}.tgz`, integrity: `sha512-${createHash('sha512').update(file).digest('base64')}` },
    }]));
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ name, 'dist-tags': { latest: [...versions.keys()].at(-1) }, versions: all }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    /** The last one is the newest. */
    async publish(manifest: { version: string } & Record<string, unknown>, files: Record<string, string>): Promise<void> {
      const place = await mkdtemp(join(folder, 'package-'));
      const whole = { name, ...manifest };
      for (const [path, text] of Object.entries({ ...files, 'package.json': JSON.stringify(whole) })) {
        await mkdir(dirname(join(place, path)), { recursive: true });
        await writeFile(join(place, path), text);
      }
      const { stdout } = await promisify(execFile)('npm pack --silent', { cwd: place, shell: true } as never) as unknown as { stdout: string };
      versions.set(manifest.version, { file: await readFile(join(place, stdout.trim())), manifest: whole });
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
