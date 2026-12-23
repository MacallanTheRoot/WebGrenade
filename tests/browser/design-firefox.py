#!/usr/bin/env python3
"""Render packaged extension pages and the portable design showcase in Firefox."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


from check_settings_pixels import check_pixels


ROOT = Path(__file__).resolve().parents[2]


SETTINGS_READINESS = Path(__file__).with_name('settings-readiness.js').read_text()


def settings_capture(fx, driver, path):
    geometry = fx.evaluate(driver, SETTINGS_READINESS)
    png = driver.get_screenshot_as_png()
    assert fx.evaluate(driver, SETTINGS_READINESS) == geometry, 'Settings changed during capture'
    pixels = check_pixels(png, geometry)
    path.write_bytes(png)
    print('PASS Settings screenshot', json.dumps({'geometry': geometry, 'pixels': pixels}))


def metrics(fx, driver):
    return fx.evaluate(driver, '''async () => {
      await document.fonts.ready;
      return {
        width: innerWidth, height: innerHeight,
        clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
        font: getComputedStyle(document.body).fontFamily,
        loaded: [...document.fonts].filter(font => font.status === "loaded").map(font => font.family.replaceAll('"', '')),
        external: performance.getEntriesByType("resource").filter(r => /^https?:/.test(r.name)).length,
        domReadyMs: Math.round(performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd)
      };
    }''')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('evidence', type=Path)
    parser.add_argument('--stage', default='after', choices=('before', 'after'))
    parser.add_argument('--edition', default='release', choices=('release', 'esr'))
    args = parser.parse_args()
    output = args.evidence.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='wg-gecko-design-') as scratch:
        xpi = Path(scratch) / 'temporary-addon.xpi'
        shutil.copyfile(args.package, xpi)
        os.environ.update(WG_FIXTURE_ORIGIN='http://127.0.0.1:9', WG_FIXTURE_PROXY='http://127.0.0.1:9')
        # Keep startup and temporary XPI installation identical to the packaged browser suite.
        sys.argv[1:] = [str(xpi), scratch, 'smoke', args.edition]
        import firefox as fx
        from selenium.webdriver.common.keys import Keys

        driver = fx.start(scratch)
        suffix = 'firefox' if args.edition == 'release' else 'firefox-esr'
        try:
            for name, route, module, size in (
                ('popup', '', 'media', (600, 650)),
                ('dashboard', '?view=full', 'media', (1440, 900)),
                ('settings', '?view=full&module=settings', 'settings', (1440, 900)),
                ('utilities', '?view=full', 'utils', (1440, 900)),
                ('dense', '?view=full', 'password', (1280, 800)),
                ('dashboard-1024', '?view=full', 'media', (1024, 768)),
            ):
                viewport(driver, *size)
                if name != 'popup':
                    fx.evaluate(driver, '(name) => chrome.storage.local.set({lastActiveModule: name})', module)
                fx.load(driver, fx.ROOT + 'popup.html' + route)
                selector = f'.module-content.active[data-module="{module}"]'
                fx.wait(driver, lambda d: d.find_element('css selector', selector).is_displayed())
                if module == 'utils':
                    if args.stage == 'after':
                        fx.wait(driver, lambda d: d.find_element('id', 'focus-progress-ruler').is_displayed())
                    fx.evaluate(driver, '() => document.getElementById("focus-timer-display").scrollIntoView({block:"center"})')
                data = metrics(fx, driver)
                assert data['width'] == data['scrollWidth'], data
                assert data['external'] == 0, data
                if args.stage == 'after':
                    assert {'WG Inter', 'WG Space Grotesk'} <= set(data['loaded']), data
                    assert fx.evaluate(driver, '() => document.querySelector("[aria-current=page]").dataset.module') == module
                    if module == 'utils':
                        assert fx.evaluate(driver, '''() => {
                            const ruler = document.getElementById("focus-progress-ruler");
                            return !ruler.hidden && ruler.querySelector("progress").value === 0;
                        }''')
                path = output / f'{args.stage}-{name}-{suffix}.png'
                if module == 'settings' and args.stage == 'after':
                    settings_capture(fx, driver, path)
                    fx.run_extension_errors(driver)
                else:
                    driver.save_screenshot(str(path))
                if module == 'utils' and args.stage == 'after':
                    driver.find_element('css selector', '.wg-focus-face').screenshot(str(output / f'after-focus-{suffix}.png'))
                print(args.stage, name, json.dumps(data))
            if args.stage == 'after':
                showcase = Path(scratch) / 'showcase'
                subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/design-showcase.py'), '--export', str(showcase)],
                               check=True, stdout=subprocess.DEVNULL)
                driver.get((showcase / 'index.html').as_uri())
                for width, height in ((1440, 900), (1280, 800), (1024, 768), (480, 800), (460, 800), (420, 800)):
                    # Firefox chrome enforces a minimum outer-window width. A
                    # same-directory iframe gives the narrow fixture its exact CSS viewport.
                    frame = None
                    if width < 500:
                        driver.switch_to.default_content()
                        wrapper = showcase / 'compact.html'
                        wrapper.write_text(f'<!doctype html><title>Compact fixture</title><body style="margin:0">'
                                           f'<iframe title="Compact design showcase" src="index.html" '
                                           f'width="{width}" height="{height}" style="display:block;border:0"></iframe>')
                        viewport(driver, 720, height)
                        driver.get(wrapper.as_uri())
                        frame = driver.find_element('tag name', 'iframe')
                        driver.switch_to.frame(frame)
                    else:
                        viewport(driver, width, height)
                    data = metrics(fx, driver)
                    assert data['width'] == width and data['scrollWidth'] == data['clientWidth'], data
                    assert {'WG Inter', 'WG Space Grotesk', 'WG JetBrains Mono'} == set(data['loaded']), data
                    assert data['external'] == 0, data
                    shot = output / f'showcase-{width}-{suffix}.png'
                    if frame:
                        driver.switch_to.default_content()
                        frame.screenshot(str(shot))
                    else:
                        driver.save_screenshot(str(shot))
                viewport(driver, 1024, 768)
                driver.get((showcase / 'index.html').as_uri())
                trigger = driver.find_element('id', 'open-dialog')
                trigger.send_keys(Keys.ENTER)
                assert fx.evaluate(driver, '() => document.querySelector("dialog").open')
                driver.switch_to.active_element.send_keys(Keys.ESCAPE)
                assert driver.switch_to.active_element.get_attribute('id') == 'open-dialog'
                toggle = driver.find_element('css selector', '#forms input[role=switch]')
                toggle.send_keys(Keys.SPACE)
                assert not toggle.is_selected()
                assert fx.evaluate(driver, '''() =>
                  getComputedStyle(document.querySelector("#forms input[role=switch] + span")).outlineStyle === "solid"
                ''')
                driver.save_screenshot(str(output / f'keyboard-focus-{suffix}.png'))
                print('PASS Firefox portable showcase: fonts, keyboard and six viewports')
        finally:
            driver.quit()


def viewport(driver, width, height):
    outer_width, outer_height, inner_width, inner_height = driver.execute_script(
        'return [outerWidth, outerHeight, innerWidth, innerHeight]')
    driver.set_window_size(width + outer_width - inner_width, height + outer_height - inner_height)


if __name__ == '__main__':
    main()
