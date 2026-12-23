// A full made-up board to look at the app by hand and to take the pictures of the docs: own roadmaps, Claude Code and
// Codex at work, results of every kind and a plugin. `node test/ui/demo.mjs` prints the URL and serves until Ctrl-C.
// Everything in it is invented here. `--empty` serves a fresh install instead, `--english` has it all in English.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import english from './demo-en.mjs';
import { main } from '../../src/cli/_main.mjs';
import { createDaemon } from '../../src/daemon/daemon.mjs';
import { runHook } from '../../src/hooks/run.mjs';

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
};
const which = (name) => {
  try {
    return execFileSync('/usr/bin/env', ['which', name]).toString().trim();
  } catch {
    return null;
  }
};

// ---- things agents could have made ----

const lampSvg = (hue, tilt, dark) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600">
<defs><linearGradient id="w" x2="0" y2="1"><stop stop-color="hsl(${hue} 30% ${dark ? 14 : 90}%)"/><stop offset="1" stop-color="hsl(${hue} 34% ${dark ? 8 : 78}%)"/></linearGradient>
<radialGradient id="g"><stop stop-color="hsl(${hue + 20} 100% 88%)" stop-opacity=".95"/><stop offset="1" stop-color="hsl(${hue + 20} 100% 70%)" stop-opacity="0"/></radialGradient>
<linearGradient id="s"><stop stop-color="hsl(${hue} 62% 62%)"/><stop offset=".45" stop-color="hsl(${hue} 70% 78%)"/><stop offset="1" stop-color="hsl(${hue} 55% 42%)"/></linearGradient></defs>
<rect width="800" height="600" fill="url(#w)"/><rect y="452" width="800" height="148" fill="hsl(${hue + 180} 14% ${dark ? 16 : 66}%)"/>
<ellipse cx="400" cy="486" rx="190" ry="24" fill="#000" opacity=".22"/><ellipse cx="400" cy="330" rx="330" ry="260" fill="url(#g)"/>
<g transform="rotate(${tilt} 400 480)"><rect x="391" y="250" width="18" height="226" rx="9" fill="hsl(${hue} 18% 30%)"/><ellipse cx="400" cy="480" rx="86" ry="17" fill="hsl(${hue} 18% 26%)"/>
<path d="M322 128h156l62 158q-140 34-280 0z" fill="url(#s)"/><ellipse cx="400" cy="128" rx="78" ry="13" fill="hsl(${hue} 60% 84%)"/></g></svg>`;

const textureSvg = (hue) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="hsl(${hue} 40% 46%)"/>${Array.from({ length: 34 }, (_, i) =>
  `<path d="M0 ${i * 16 + Math.sin(i * 1.7) * 6}Q128 ${i * 16 + Math.sin(i) * 26} 256 ${i * 16 + 4}T512 ${i * 16 + Math.cos(i) * 12}" fill="none" stroke="hsl(${hue - 6} ${36 + (i % 5) * 5}% ${28 + (i * 7) % 26}%)" stroke-width="${2 + (i * 5) % 7}"/>`).join('')}</svg>`;

const posterSvg = (hue, word, when) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800"><rect width="600" height="800" fill="hsl(${hue} 80% 94%)"/><circle cx="410" cy="250" r="190" fill="hsl(${hue} 78% 60%)"/><circle cx="220" cy="420" r="150" fill="hsl(${hue + 150} 52% 40%)" style="mix-blend-mode:multiply"/><text x="44" y="700" font-family="Helvetica,Arial,sans-serif" font-size="86" font-weight="800" fill="hsl(${hue + 150} 60% 16%)">${word}</text><text x="48" y="744" font-family="Helvetica,Arial,sans-serif" font-size="26" fill="hsl(${hue + 150} 40% 30%)">${when}</text></svg>`;

// A turned vase, as binary glTF: positions, normals and indices of one mesh.
export function vaseGlb(rings = 40, sides = 48) {
  const radius = (t) => 0.32 + 0.3 * Math.sin(t * Math.PI * 0.92 + 0.25) - 0.14 * Math.sin(t * Math.PI * 2.3) * t;
  const positions = [], normals = [], indices = [];
  for (let r = 0; r <= rings; r += 1) for (let s = 0; s <= sides; s += 1) {
    const t = r / rings, a = (s / sides) * Math.PI * 2, slope = (radius(t + 0.01) - radius(t - 0.01)) / 0.03;
    const flute = 1 + 0.025 * Math.cos(a * 12), n = Math.hypot(1, slope);
    positions.push(Math.cos(a) * radius(t) * flute, t * 1.5, Math.sin(a) * radius(t) * flute);
    normals.push(Math.cos(a) / n, -slope / n, Math.sin(a) / n);
    if (r < rings && s < sides) {
      const i = r * (sides + 1) + s;
      indices.push(i, i + sides + 1, i + 1, i + 1, i + sides + 1, i + sides + 2);
    }
  }
  const parts = [Buffer.from(new Float32Array(positions).buffer), Buffer.from(new Float32Array(normals).buffer), Buffer.from(new Uint32Array(indices).buffer)];
  const bin = Buffer.concat(parts);
  const range = (axis, pick) => pick(...Array.from({ length: positions.length / 3 }, (_, i) => positions[i * 3 + axis]));
  let at = 0;
  const views = parts.map((part) => ({ buffer: 0, byteOffset: (at += part.length) - part.length, byteLength: part.length }));
  const json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.72, 0.36, 0.22, 1], roughnessFactor: 0.7, metallicFactor: 0 } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: [0, 1, 2].map((i) => range(i, Math.min)), max: [0, 1, 2].map((i) => range(i, Math.max)) },
      { bufferView: 1, componentType: 5126, count: normals.length / 3, type: 'VEC3' }, { bufferView: 2, componentType: 5125, count: indices.length, type: 'SCALAR' }],
    bufferViews: views, buffers: [{ byteLength: bin.length }],
  });
  const text = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const head = Buffer.alloc(20);
  head.write('glTF');
  [2, 28 + text.length + bin.length, text.length].forEach((n, i) => head.writeUInt32LE(n, 4 + i * 4));
  head.write('JSON', 16);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length);
  binHead.write('BIN\0', 4);
  return Buffer.concat([head, text, binHead, bin]);
}

// ---- the board ----

export async function startDemo({ empty = false, config = {}, update = null, language = 'es', cloud = null } = {}) {
  // Any text of the demo, wherever it is in what is given.
  const said = (value) => (language === 'es' || value === null ? value : Array.isArray(value) ? value.map(said)
    : typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, each]) => [said(key), said(each)])) : english[value] ?? value);
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-demo-')));
  const root = path.join(base, 'projects');
  const home = path.join(base, 'home');
  const claude = path.join(base, 'claude');
  const codex = path.join(base, 'codex');
  const git = which('git');
  const repos = ['acme-lamps', 'acme-shop', 'globex-app', 'globex-fair'];
  write(path.join(base, 'bin', '.keep'), '');
  fs.symlinkSync(git, path.join(base, 'bin', 'git'));
  if (!empty) for (const repo of repos) {
    fs.mkdirSync(path.join(root, repo), { recursive: true });
    execFileSync(git, ['init', '-q', '-b', 'main', path.join(root, repo)], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  } else fs.mkdirSync(root, { recursive: true });
  write(path.join(home, 'config.json'), {
    roots: [root], projects: said({ Lámparas: ['acme-lamps'], Tienda: ['acme-shop'], 'App Globex': ['globex-app'], Feria: ['globex-fair'] }), appearance: { language }, updates: { check: false }, ...config,
  });
  if (update) write(path.join(home, 'update.json'), { latest: update, checkedAt: new Date().toISOString(), error: null });
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, PATH: path.join(base, 'bin'), HOME: base, ...(cloud ? { FLIGHTDECK_CLOUD_URL: cloud } : {}) };
  const at = (repo) => path.join(root, repo);
  // One command, as an agent runs it: `as` is its session.
  const fdeck = async (repo, args, as = null) => {
    let out = '';
    const code = await main(said(args), { env: { ...env, ...(as ? { CLAUDE_CODE_SESSION_ID: as } : {}) }, cwd: repo ? at(repo) : root, stdout: { write: (text) => (out += text) }, stderr: { write: (text) => (out += text) } });
    if (code !== 0) throw new Error(`fdeck ${args.join(' ')}: ${code} ${out}`);
    return out;
  };
  const started = Date.now() - 10_000;
  let sessions = 0;
  const session = async (tool, id, repo, title, events, steps, extra = {}) => {
    [title, steps, extra] = [title, steps, extra].map(said);
    const transcript = path.join(base, 'transcripts', `${id}.jsonl`);
    if (steps) for (const [i, [subject, status, active]] of steps.entries()) write(path.join(claude, 'tasks', id, `${i + 1}.json`), { id: String(i + 1), subject, activeForm: active ?? subject, status });
    if (tool === 'codex') write(transcript, `${JSON.stringify({ type: 'response_item', timestamp: new Date().toISOString(), payload: { type: 'function_call', name: 'update_plan', arguments: JSON.stringify({ plan: extra.plan }) } })}\n`);
    else if (!steps || extra.act) write(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', name: extra.act?.[0] ?? 'Edit', input: extra.act?.[1] ?? { file_path: '/x/index.js' } }] } })}\n`);
    else write(transcript, '');
    for (const event of events) {
      await runHook([tool, event], { env, stdin: Readable.from([JSON.stringify({
        session_id: id, cwd: at(repo), hook_event_name: event, prompt_id: 'p-1', transcript_path: transcript, ...(title ? { session_title: title } : {}),
        ...(event === 'PermissionRequest' ? { tool_name: 'Bash', tool_input: { command: 'synthetic' } } : {}),
        ...(event === 'Stop' ? { stop_hook_active: false, background_tasks: [], session_crons: [], last_assistant_message: '' } : {}),
      })]) });
    }
    // One second after the one before: made in a moment, they would come in whatever order the machine's speed gave.
    const file = path.join(env.FLIGHTDECK_HOME, 'sessions', `${tool}-${id}.json`);
    write(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), lastEvent: new Date(started + ++sessions * 1000).toISOString() }));
  };

  if (!empty) {
    const ID = (n) => `0d0d0d0d-0000-4000-8000-00000000000${n}`;
    await session('claude', ID(1), 'acme-lamps', null, ['UserPromptSubmit'], [
      ['Modelar la base', 'completed'], ['Modelar la pantalla', 'completed'], ['Ajustar la luz cálida', 'in_progress', 'Ajustando la luz cálida de la escena'], ['Renderizar las tres vistas', 'pending'], ['Exportar para la web', 'pending'],
    ]);
    await session('claude', ID(2), 'acme-shop', null, ['UserPromptSubmit'], [
      ['Leer el carrito', 'completed'], ['Sumar el envío', 'in_progress', 'Sumando el costo de envío al total'], ['Probar con tres direcciones', 'pending'],
    ]);
    await session('codex', ID(3), 'globex-app', 'Traducir la app', ['UserPromptSubmit'], null, { plan: [{ step: 'Traducir el inicio', status: 'completed' }, { step: 'Traducir los avisos al portugués', status: 'in_progress' }, { step: 'Revisar los textos largos', status: 'pending' }] });
    await session('claude', ID(4), 'globex-fair', null, ['UserPromptSubmit', 'Stop'], null);
    await session('claude', ID(5), 'globex-app', 'Revisar los permisos', ['UserPromptSubmit', 'PermissionRequest'], null);

    const plan = (repo, body, ...more) => {
      const file = path.join(base, 'plan.json');
      write(file, said(body));
      return fdeck(repo, ['plan', 'new', '--from', file, ...more]);
    };
    await plan('acme-lamps', {
      title: 'Lámpara Brisa: del boceto a la web', goal: 'Tener la lámpara modelada, con tres vistas y un video corto, lista para mostrar en la página.',
      tasks: [
        { title: 'Elegir la forma', criteria: ['Tres bocetos para comparar', 'Una forma elegida'] },
        { title: 'Modelar y texturar', depends: ['T-01'], criteria: ['Se puede girar en 3D', 'La madera se repite sin cortes'] },
        { title: 'Luz y vistas finales', detail: 'Luz cálida, fondo liso, tres ángulos.', depends: ['T-02'], criteria: ['Vista de frente', 'Vista de tres cuartos', 'Vista de noche'] },
        { title: 'Video que la muestra girando', depends: ['T-03'] }, { title: 'Subirla a la página', depends: ['T-04'] },
      ],
    });
    await fdeck('acme-lamps', ['task', 'start', 'T-01'], ID(1));
    await fdeck('acme-lamps', ['task', 'check', 'T-01', '1'], ID(1));
    await fdeck('acme-lamps', ['task', 'check', 'T-01', '2'], ID(1));
    await fdeck('acme-lamps', ['task', 'done', 'T-01', 'Tres bocetos; quedó la pantalla cónica, que es la que mejor reparte la luz.'], ID(1));
    await fdeck('acme-lamps', ['task', 'start', 'T-02'], ID(1));
    const made = (name, content) => {
      const file = path.join(base, 'made', name);
      write(file, content);
      return file;
    };
    await fdeck('acme-lamps', ['result', 'add', 'T-01', made('bocetos.svg', lampSvg(200, -6, false)), '--name', 'Boceto elegido'], ID(1));
    await fdeck('acme-lamps', ['result', 'add', 'T-02', made('base.glb', vaseGlb()), '--name', 'Base torneada', '--note', 'Lista para girar. Falta el cable.'], ID(1));
    await fdeck('acme-lamps', ['result', 'add', 'T-02', made('madera.svg', textureSvg(26)), '--name', 'Textura de madera'], ID(1));
    await fdeck('acme-lamps', ['task', 'done', 'T-02', 'Base y pantalla modeladas, con textura de madera.'], ID(1));
    await fdeck('acme-lamps', ['task', 'start', 'T-03', 'Ajusto la luz cálida'], ID(1));
    await fdeck('acme-lamps', ['task', 'check', 'T-03', '1'], ID(1));
    for (const [i, hue] of [48, 40, 30].entries()) await fdeck('acme-lamps', ['result', 'add', 'T-03', made(`frente-${i}.svg`, lampSvg(hue, 0, false)), '--name', 'Vista de frente', '--note', ['Muy amarilla', 'Mejor, falta contraste', 'Luz cálida de verdad'][i]], ID(1));
    await fdeck('acme-lamps', ['result', 'add', 'T-03', made('noche.svg', lampSvg(24, 0, true)), '--name', 'Vista de noche'], ID(1));
    const ffmpeg = which('ffmpeg');
    if (ffmpeg) {
      const film = path.join(base, 'made', 'giro.mp4');
      try {
        execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'gradients=s=640x480:c0=0xf2b36b:c1=0x5a2d12:x0=0:y0=0:x1=640:y1=480:speed=0.03:d=3', '-pix_fmt', 'yuv420p', film]);
        await fdeck('acme-lamps', ['result', 'add', 'T-03', film, '--name', 'Prueba de giro'], ID(1));
      } catch {
        // Without that filter the board has no film.
      }
    }

    await plan('acme-shop', {
      title: 'Envíos en la tienda', goal: 'Que quien compra vea cuánto cuesta el envío antes de pagar.',
      tasks: [{ title: 'Calcular el envío por dirección' }, { title: 'Mostrarlo en el carrito', depends: ['T-01'] }, { title: 'Elegir el correo', detail: 'Hay dos opciones con precios distintos.' }, { title: 'Avisar cuando sale el paquete', depends: ['T-02'] }],
    });
    await fdeck('acme-shop', ['task', 'start', 'T-01', 'Sumo el costo de envío al total'], ID(2));
    await fdeck('acme-shop', ['task', 'ask', 'T-03', '¿Usamos el correo más barato, que tarda 5 días, o el que llega en 2 y cuesta el doble?'], ID(2));

    await plan('globex-fair', {
      title: 'Afiche de la feria', goal: 'Un afiche para imprimir y dos versiones para redes.',
      tasks: [{ title: 'Tres propuestas de color' }, { title: 'Versión para imprimir', depends: ['T-01'] }, { title: 'Versiones para redes', depends: ['T-02'] }],
    });
    await fdeck('globex-fair', ['task', 'start', 'T-01'], ID(4));
    for (const [name, hue] of [['Propuesta coral', 8], ['Propuesta lima', 78], ['Propuesta lila', 268]]) await fdeck('globex-fair', ['result', 'add', 'T-01', made(`${name}.svg`, posterSvg(hue, said('Feria'), said('del 4 al 9 de marzo'))), '--name', name], ID(4));
    await fdeck('globex-fair', ['task', 'ask', 'T-01', '¿Con cuál de las tres propuestas sigo?'], ID(4));

    await plan('globex-app', { title: 'Modo sin conexión', tasks: [{ title: 'Guardar lo último que se vio' }, { title: 'Avisar cuando no hay red' }] });
    await fdeck('globex-app', ['task', 'block', 'T-01', 'Falta la clave del servidor de pruebas']);
    await fdeck('globex-app', ['plugin', 'new', 'semana', '--title', 'Mi semana']);
  }
  await main(['reindex'], { env, cwd: root, stdout: { write() {} }, stderr: { write() {} } });
  const daemon = createDaemon({ env, notify: async () => {}, openSession: async () => ({ code: 0 }), openUrl: async () => {} });
  if (!(await daemon.open()).ok) throw new Error('daemon did not open');
  const server = await daemon.serve();
  return { url: server.url, token: server.token, daemon, env, base, root, home, fdeck, async stop() {
    await daemon.stop();
    fs.rmSync(base, { recursive: true, force: true });
  } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const demo = await startDemo({ empty: process.argv.includes('--empty'), update: process.argv.includes('--update') ? '9.9.9' : null, language: process.argv.includes('--english') ? 'en' : 'es' });
  process.stdout.write(`${demo.url}\n`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => demo.stop().then(() => process.exit(0)));
}
