#!/usr/bin/env node
// Measures the sound the volume booster sends to the speakers. The page and its media are local.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { cp, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');

// Two minutes of a quiet 440 Hz tone, so doubling it stays far below clipping.
function tone(rate = 8000, seconds = 120) {
  const data = Buffer.alloc(44 + rate * seconds * 2);
  data.write('RIFF', 0); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(data.length - 44, 40);
  for (let i = 0; i < rate * seconds; i++) data.writeInt16LE(Math.round(3000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
  return data;
}

// Runs in the extension's isolated world before the tool does.
function installProbe() {
  if (globalThis.wgProbe) return;
  const probe = globalThis.wgProbe = { meters: [], captured: new Set() };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (target, ...rest) {
    if (target instanceof AudioDestinationNode) {
      const meter = target.context.createAnalyser();
      meter.fftSize = 8192;
      connect.call(this, meter);
      probe.meters.push(meter);
    }
    return connect.call(this, target, ...rest);
  };
  const create = AudioContext.prototype.createMediaElementSource;
  AudioContext.prototype.createMediaElementSource = function (media) {
    const node = create.call(this, media);
    probe.captured.add(media);
    return node;
  };
}

function readProbe() {
  return {
    captured: [...wgProbe.captured].map(media => media.id),
    running: wgProbe.meters.some(meter => meter.context.state === 'running'),
    peak: Math.max(0, ...wgProbe.meters.filter(meter => meter.context.state === 'running').map(meter => {
      const samples = new Float32Array(meter.fftSize);
      meter.getFloatTimeDomainData(samples);
      return Math.max(...samples);
    }))
  };
}

async function main() {
  const work = await mkdtemp(join(tmpdir(), 'wg-volume-'));
  const extension = join(work, 'extension');
  await cp(resolve(process.argv[2]), extension, { recursive: true });
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions = manifest.optional_host_permissions;
  delete manifest.optional_host_permissions;
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
  const sound = tone();
  let port;
  const server = createServer((request, response) => {
    if (request.url === '/redirect.wav') {
      response.writeHead(302, { Location: `http://localhost:${port}/tone.wav` });
      return response.end();
    }
    const media = request.url.endsWith('.wav');
    response.setHeader('Content-Type', media ? 'audio/wav' : 'text/html');
    if (media) return response.end(sound);
    const autoplay = request.url === '/autoplay';
    const source = request.url === '/foreign' ? `http://localhost:${port}/tone.wav` : request.url === '/redirected' ? '/redirect.wav' : '/tone.wav';
    response.end(`<!doctype html><title>Sound</title><button id="play">Play</button>
      <video id="main" src="${source}" ${autoplay ? 'autoplay muted' : ''} loop></video>
      <script>document.getElementById('play').onclick = () => document.getElementById('main').play();</script>`);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  let context;
  try {
    context = await chromium.launchPersistentContext(join(work, 'profile'), { channel: 'chromium',
      ignoreDefaultArgs: ['--mute-audio'],
      args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`, '--mute-audio'] });
    context.setDefaultTimeout(5000);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const root = new URL('popup.html', worker.url()).href;

    async function open(path, play = true) {
      const site = await context.newPage();
      await site.goto(origin + path);
      if (play) await site.locator('#play').click();
      const tab = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url).id, origin + path);
      const run = func => worker.evaluate(async ([tabId, source]) => (await chrome.scripting.executeScript({
        target: { tabId }, func: source === 'install' ? globalThis.installProbe : globalThis.readProbe
      }))[0].result, [tab, func]);
      await run('install');
      const control = await context.newPage();
      await control.goto(`${root}?view=full&module=media#tab=${tab}`);
      await control.locator('#toggle-volume-booster:enabled').waitFor({ state: 'attached' });
      const toggle = async () => {
        await control.locator('#toggle-volume-booster').evaluate(element => element.click());
        await control.waitForTimeout(150);
      };
      const level = async value => {
        await control.locator('#volume-boost-slider').evaluate((element, value) => {
          element.value = value;
          element.dispatchEvent(new Event('input', { bubbles: true }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
        }, value);
      };
      const peak = async (expected, name) => {
        let found;
        for (let attempt = 0; attempt < 12; attempt++) {
          await control.waitForTimeout(150);
          found = await run('read');
          if (Math.abs(found.peak - expected) < expected * .15) return found;
        }
        assert.fail(`${name}: expected a peak near ${expected}, found ${JSON.stringify(found)}`);
      };
      return { site, control, toggle, level, peak, read: () => run('read'), close: async () => { await control.close(); await site.close(); } };
    }
    await worker.evaluate(`globalThis.installProbe = ${installProbe}; globalThis.readProbe = ${readProbe}; undefined`);
    const failures = [];
    async function check(name, test) {
      try { await test(); console.log('PASS ' + name); } catch (error) { failures.push(name); console.log(`FAIL ${name}: ${error.message}`); }
    }
    const base = 3000 / 32768;

    const main = await open('/');
    await check('slider and switch double the sound', async () => {
      await main.level(200);
      if (!await main.control.locator('#toggle-volume-booster').isChecked()) await main.toggle();
      await main.level(200);
      await main.peak(base * 2, 'boost');
    });
    await check('sound survives a hidden player', async () => {
      await main.site.evaluate(async () => {
        const video = document.getElementById('main');
        video.style.display = 'none';
        document.body.append(document.createElement('i'));
        await new Promise(done => setTimeout(done, 100));
        video.style.display = '';
        document.body.append(document.createElement('i'));
      });
      await main.peak(base * 2, 'after hiding');
    });
    await check('sound survives a moved player', async () => {
      await main.site.evaluate(async () => {
        const video = document.getElementById('main');
        video.remove();
        await new Promise(done => setTimeout(done, 100));
        document.body.append(video);
        await video.play();
      });
      await main.peak(base * 2, 'after moving');
    });
    await check('turning off keeps normal sound and turning on boosts again', async () => {
      await main.toggle();
      await main.peak(base, 'off');
      await main.toggle();
      await main.peak(base * 2, 'on again');
    });
    await check('media added later is boosted', async () => {
      await main.site.evaluate(async () => {
        document.getElementById('main').pause();
        const audio = new Audio('/tone.wav');
        audio.id = 'late';
        document.body.append(audio);
        await audio.play();
      });
      await main.peak(base * 2, 'late media');
    });
    await main.close();

    for (const [path, name] of [['/foreign', 'media from another origin'], ['/redirected', 'media redirected to another origin']]) {
      await check(`${name} keeps its own sound`, async () => {
        const page = await open(path);
        await page.site.waitForFunction(() => document.getElementById('main').currentTime > .1);
        await page.toggle();
        await page.level(200);
        await page.control.waitForTimeout(400);
        assert.deepEqual((await page.read()).captured, []);
        await page.control.getByText('This site does not let extensions change the sound of this media.').first().waitFor();
        await page.close();
      });
    }
    await check('a page without a user gesture is not silenced', async () => {
      const page = await open('/autoplay', false);
      await page.toggle();
      await page.level(200);
      await page.control.waitForTimeout(400);
      const { captured, running } = await page.read();
      assert.ok(!captured.length || running, 'media was captured by a context that may not play');
      await page.site.bringToFront();
      await page.site.locator('#play').click();
      await page.site.evaluate(() => { document.getElementById('main').muted = false; });
      await page.peak(base * 2, 'after a gesture');
      await page.close();
    });
    await check("the page's own audio graph keeps working", async () => {
      const page = await open('/');
      await page.toggle();
      await page.level(200);
      await page.control.waitForTimeout(300);
      const result = await page.site.evaluate(async () => {
        const context = new AudioContext();
        class Own extends AudioContext { own() { return true; } }
        const custom = new Own();
        const tone = context.createOscillator();
        const quiet = context.createGain();
        quiet.gain.value = .1;
        tone.connect(quiet);
        const returned = quiet.connect(context.destination) === context.destination;
        quiet.disconnect(context.destination);
        await context.suspend();
        window.dispatchEvent(new CustomEvent('__wgSetMasterVolume', { detail: 1.5 }));
        await new Promise(done => setTimeout(done, 200));
        const output = { returned, state: context.state, subclass: typeof custom.own };
        await Promise.all([context.close(), custom.close()]);
        return output;
      });
      assert.deepEqual(result, { returned: true, state: 'suspended', subclass: 'function' });
      await page.close();
    });
    assert.deepEqual(failures, []);
  } finally {
    await context?.close();
    server.close();
    await rm(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
