<div align="center">

<img src="src/shared/icons/icon-128.png" alt="" width="96">

# WebGrenade

**Browser tools for links, colors, media, cookies, focus and page display, in one panel.**

[![Version](https://img.shields.io/badge/version-5.0.0-ff6b00)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-MIT-ff6b00)](src/shared/LICENSE)
[![Firefox Add-ons](https://img.shields.io/badge/Firefox-Install-FF7139?logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/firefox/addon/webgrenade/)
[![Chrome Web Store](https://img.shields.io/badge/Chrome-Install-4285F4?logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/web-grenade/epdkpdpihijpabbjhmfnegfjgaelooeb)

[English](#english) · [Türkçe](#türkçe)

<img src="screenshots/overview.png" alt="WebGrenade dashboard with a running Focus session" width="820">

</div>

## English

### Install

| Browser | How |
| --- | --- |
| Firefox | [Mozilla Add-ons](https://addons.mozilla.org/firefox/addon/webgrenade/) |
| Chrome, Edge, Brave | [Chrome Web Store](https://chromewebstore.google.com/detail/web-grenade/epdkpdpihijpabbjhmfnegfjgaelooeb) |

Store reviews can take a few days, so a store can still offer an earlier version than this page describes.

### New in 5.0.0

- **Firefox sidebar.** Keep WebGrenade open next to the page. It follows the tab you select.
- **Keyboard shortcuts** for the popup, Focus, Dark Mode, the color picker and the sidebar.
- **Copy clean link** removes tracking parameters such as `utm_source` and `fbclid`.
- **Video speed** from 0.25× to 4×, remembered per site.
- **Ad Blocker** with more than 52,000 hosts from [EasyList](https://easylist.to/).
- A rebuilt **Volume Booster** that remembers each site.

See the [changelog](CHANGELOG.md) for everything else.

### Tools

| Module | What it does |
| --- | --- |
| Media | Volume up to 300%, video speed, video sources found on the page |
| Lyrics | Lyrics from Genius for the song that is playing |
| Links | Clean links, short links with is.gd or TinyURL, QR codes made on your device |
| Color Studio | Pick a color from the page, copy HEX or RGB, keep a palette |
| Quick Notes | A local notepad that saves as you type |
| Security Hub | Strong passwords. Generated passwords are not saved |
| Cookies | View, edit, import, export and delete cookies of a site |
| Feeds | Read RSS and Atom feeds |
| Utilities | Focus timer with site blocking, Dark Mode, Popup Blocker, Ad Blocker, Page Cleaner, Right Click Unlocker, Picture-in-Picture, Markdown links, form filler, History Cleaner |
| Settings | Permissions, shortcuts and User-Agent profiles |

Limits worth knowing: Ad Blocker does not remove ads inside YouTube videos. Some sites do not let extensions change the volume of their media. Looking up YouTube downloads with your own RapidAPI key is available in Firefox only.

<p align="center">
  <img src="screenshots/popup.png" alt="Toolbar popup" width="250">
  <img src="screenshots/links.png" alt="Links module with a QR code" width="560">
</p>
<p align="center">
  <img src="screenshots/utilities.png" alt="Utilities module" width="405">
  <img src="screenshots/color-studio.png" alt="Color Studio module" width="405">
</p>

### Keyboard shortcuts

| Action | Default |
| --- | --- |
| Open WebGrenade | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> |
| Start, pause or resume Focus | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd> |
| Dark Mode on this page | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> |
| Pick a color | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> |
| Firefox sidebar | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> |

Change them under **Settings → Keyboard shortcuts**. A browser leaves a shortcut empty if something else already uses it.

### Permissions and privacy

WebGrenade has no server and no telemetry. Notes, settings and history stay in your browser profile.

Cookies, history, notifications and site access are optional. WebGrenade asks for them when a tool needs them, or all at once if you select **Allow all permissions** in the popup. Review or revoke them under **Settings → Permissions**.

Short links, feeds, lyrics, reverse image search and the Firefox media provider contact an outside service when you use them. The [privacy policy](PRIVACY.md) lists who receives what.

### Build from source

You need Python 3.12 or newer. Node 24 is needed for the checks.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run verify -- --strict
```

Load `dist/chrome` with **Load unpacked** in Chrome, or `dist/firefox/manifest.json` with **Load Temporary Add-on** in Firefox. Edit the files in `src`, not in `dist`. More in [building](docs/DEVELOPMENT.md) and [testing](docs/TESTING.md).

### Contributing

Found a bug or missing something? [Open an issue](https://github.com/MacallanTheRoot/webgrenade/issues).

Made by [MacallanTheRoot](https://github.com/MacallanTheRoot). [MIT license](src/shared/LICENSE). The ad host list comes from EasyList under [CC BY-SA 3.0](src/shared/ad-rules-LICENSE.txt).

---

## Türkçe

### Kurulum

| Tarayıcı | Nereden |
| --- | --- |
| Firefox | [Mozilla Eklentileri](https://addons.mozilla.org/tr/firefox/addon/webgrenade/) |
| Chrome, Edge, Brave | [Chrome Web Mağazası](https://chromewebstore.google.com/detail/web-grenade/epdkpdpihijpabbjhmfnegfjgaelooeb) |

Mağaza incelemesi birkaç gün sürebilir. Bu yüzden mağazada bir süre daha eski sürüm görünebilir.

### 5.0.0 ile gelenler

- **Firefox kenar çubuğu.** WebGrenade'i sayfanın yanında açık tutun. Seçtiğiniz sekmeyi takip eder.
- **Klavye kısayolları:** popup, Focus, Dark Mode, renk seçici ve kenar çubuğu için.
- **Copy clean link**, `utm_source` ve `fbclid` gibi takip parametrelerini bağlantıdan siler.
- **Video hızı**, 0,25× ile 4× arasında ayarlanır ve her site için hatırlanır.
- **Reklam engelleyici**, [EasyList](https://easylist.to/) listesinden 52.000'den fazla adresi engeller.
- **Ses yükseltici** yeniden yazıldı ve her sitenin seviyesini hatırlıyor.

Diğer değişiklikler [sürüm notlarında](CHANGELOG.md).

### Araçlar

| Modül | Ne yapar |
| --- | --- |
| Media | Sesi %300'e kadar yükseltir, video hızını değiştirir, sayfadaki video kaynaklarını bulur |
| Lyrics | Çalan şarkının sözlerini Genius'tan getirir |
| Links | Bağlantıyı temizler, is.gd veya TinyURL ile kısaltır, QR kodunu cihazınızda üretir |
| Color Studio | Sayfadan renk seçer, HEX veya RGB kopyalar, palet tutar |
| Quick Notes | Yazarken kaydeden yerel not defteri |
| Security Hub | Güçlü şifre üretir. Üretilen şifreler kaydedilmez |
| Cookies | Bir sitenin çerezlerini gösterir, düzenler, içe ve dışa aktarır, siler |
| Feeds | RSS ve Atom beslemelerini okur |
| Utilities | Site engelleyen Focus sayacı, Dark Mode, Popup Blocker, Ad Blocker, Page Cleaner, Right Click Unlocker, Picture-in-Picture, Markdown bağlantısı, form doldurucu, History Cleaner |
| Settings | İzinler, kısayollar ve User-Agent profilleri |

Bilmeniz gereken sınırlar: Reklam engelleyici YouTube videolarının içindeki reklamları kaldırmaz. Bazı siteler, eklentilerin ses seviyesini değiştirmesine izin vermez. Kendi RapidAPI anahtarınızla YouTube indirme bağlantısı bulma yalnızca Firefox'ta var.

### Klavye kısayolları

| İşlem | Varsayılan |
| --- | --- |
| WebGrenade'i aç | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> |
| Focus'u başlat, duraklat veya sürdür | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>J</kbd> |
| Bu sayfada Dark Mode | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> |
| Renk seç | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> |
| Firefox kenar çubuğu | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> |

**Settings → Keyboard shortcuts** bölümünden değiştirebilirsiniz. Tuşları başka bir şey kullanıyorsa tarayıcı o kısayolu boş bırakır.

### İzinler ve gizlilik

WebGrenade'in sunucusu ve telemetrisi yoktur. Notlar, ayarlar ve geçmiş tarayıcı profilinizde kalır.

Çerez, geçmiş, bildirim ve site erişimi isteğe bağlıdır. WebGrenade bunları bir araç gerektirdiğinde ister. Popup'taki **Allow all permissions** ile hepsini bir kerede de verebilirsiniz. **Settings → Permissions** bölümünden inceleyip geri alabilirsiniz.

Bağlantı kısaltma, beslemeler, şarkı sözleri, görsel arama ve Firefox'taki medya sağlayıcısı, kullandığınızda dış bir servise bağlanır. Kime ne gönderildiği [gizlilik politikasında](PRIVACY.md) yazıyor.

### Kaynaktan derleme

Python 3.12 veya üstü gerekir. Kontroller için Node 24 de gerekir.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run verify -- --strict
```

Chrome'da **Load unpacked** ile `dist/chrome` klasörünü, Firefox'ta **Load Temporary Add-on** ile `dist/firefox/manifest.json` dosyasını yükleyin. `dist` yerine `src` altındaki dosyaları düzenleyin. Ayrıntılar [derleme](docs/DEVELOPMENT.md) ve [test](docs/TESTING.md) belgelerinde.

### Katkı

Hata mı buldunuz, bir şey mi eksik? [Issue açın](https://github.com/MacallanTheRoot/webgrenade/issues).

Geliştiren: [MacallanTheRoot](https://github.com/MacallanTheRoot). [MIT lisansı](src/shared/LICENSE). Reklam adresi listesi, EasyList'ten [CC BY-SA 3.0](src/shared/ad-rules-LICENSE.txt) lisansıyla alınmıştır.
