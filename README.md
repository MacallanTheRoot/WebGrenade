<div align="center">
  <a href="#en">🇺🇸 English</a> | <a href="#tr">🇹🇷 Türkçe</a>
</div>

<a name="en"></a>
# 💣 WebGrenade v4.3.1
### The Unified Power User Utility Suite

![Version](https://img.shields.io/badge/version-4.3.1-orange?style=for-the-badge&logo=google-chrome)
![Manifest](https://img.shields.io/badge/manifest-v3-green?style=for-the-badge&logo=webcomponents)
![License](https://img.shields.io/badge/license-MIT-orange?style=for-the-badge)
![Browser Support](https://img.shields.io/badge/browsers-chrome%20%7C%20firefox-blueviolet?style=for-the-badge)
[![Firefox Add-on](https://img.shields.io/badge/Firefox-Get%20Add--on-FF6611?style=for-the-badge&logo=firefox-browser)](https://addons.mozilla.org/en-US/firefox/addon/webgrenade/)
[![Firefox Add-on](https://img.shields.io/badge/Chrome-Get%20Add--on-FF6611?style=for-the-badge&logo=Chrome-browser)](https://chromewebstore.google.com/detail/web-grenade/epdkpdpihijpabbjhmfnegfjgaelooeb)

---

Welcome to the official repository of **WebGrenade**, a comprehensive browser utility suite designed for web developers, QA testers, and power users. WebGrenade combines local browser tools and optional external services in one dashboard.

## Development

See [Testing WebGrenade](docs/TESTING.md) for local verification, browser regression tests and unsigned development packages.

## 🛠️ What v4.3.1 Includes

WebGrenade provides a wide array of tools to enhance browsing, development, and testing workflows. The current dashboard includes:

### Main Modules
- **📊 Media Center:** Quick access hub for core browser utilities and media-related tools.
- **🔗 Link Station:** Shorten URLs with a selected provider and generate or export QR codes offline.
- **🎨 Color Studio:** Pick colors from any page, copy HEX/RGB values, and manage your palette.
- **🔐 Security Hub:** Generate strong passwords locally. Generated passwords are not saved.
- **🍪 Cookie Manager:** View, edit, add, import, export, and delete cookies for the current domain.
- **📰 RSS Reader:** Subscribe to feeds, refresh items, and manage saved sources.
- **🛠️ Utilities:** Toggle the advanced page tools below from one grouped section.
- **⚙️ Settings:** Review permissions, choose a User-Agent profile and, in Firefox, configure the optional media provider.

### Utilities Inside the Dashboard
- **🌙 Dark Mode:** Force a cleaner, high-contrast theme on supported pages.
- **🛡️ Right Click Unlocker:** Remove common right-click and copy restrictions.
- **📺 Picture-in-Picture:** Float supported video players above other windows.
- **📝 Markdown Copier:** Copy the current page title and URL in markdown format.
- **📒 Quick Notes / Scratchpad:** Keep a local note pad with autosave and markdown append support.
- **🚫 Popup Blocker:** Block overlays, popups, and aggressive modal interruptions.
- **🚫 Ad Blocker:** Block requests to more than 52,000 ad hosts from [EasyList](https://easylist.to/), except on trusted sites. Ads that a site serves itself, such as YouTube video ads, are not covered.
- **🍅 Focus Mode + Site Blocker:** Run a Pomodoro-style timer while blocking selected sites.
- **🗑️ Page Cleaner:** Hide distracting page chrome such as ads and sidebars.
- **💣 History Cleaner:** Remove browsing history entries by domain or URL scope.
- **🪄 Fake Input Filler:** Fill forms with test data for UI and QA workflows.

### Background and Behavior
- **Manifest V3 architecture:** Separate Chrome and Firefox builds with service-worker style background handling where supported.
- **Local-first storage:** Preferences, palettes, notes, feeds, and other state live in `chrome.storage.local`.
- **Cross-module integration:** Quick Notes listens for copied markdown, and Focus Mode keeps site blocking in sync with the timer.
- **Browser-specific fallbacks:** Color picking, timer behavior, and background execution adapt to Chrome and Firefox differences.

---

## 📸 Screenshots

<p align="center">
  <img src="screenshots/mediacenter.png" alt="WebGrenade Main Dashboard" width="700">
  <br>
  <em>The main dashboard providing quick access to all modules.</em>
</p>

<p align="center">
  <img src="screenshots/colorstudio.png" alt="Color Studio Module" width="340">
  <img src="screenshots/securityhub.png" alt="Security Hub" width="340">
  <br>
  <em>Left: Color Studio. Right: Security Hub (Password Generator).</em>
</p>

---

## 🦊 Firefox Version

The Firefox version of WebGrenade is optimized for the Gecko engine. Due to Firefox's robust support for various browser APIs, this version may sometimes receive experimental feature updates faster.

**Installation:**
- [Install from Mozilla Add-ons Store](https://addons.mozilla.org/en-US/firefox/addon/webgrenade/) (Official Link)
- *Or install manually via `about:debugging`.*

---

## 🌐 Chrome / Chromium Version (Manifest V3)

The Chrome version uses Manifest V3 and an extension service worker.

**Installation:**
- [Install from Chrome Web Store](https://chromewebstore.google.com/detail/web-grenade/epdkpdpihijpabbjhmfnegfjgaelooeb) (Official Link)
- *Note: Due to stricter review processes, updates might take longer to appear in the Chrome Web Store.*

---

## 🔒 Privacy & Security

WebGrenade generates QR codes locally and keeps settings, notes and module state in your browser profile.

- **Permissions:** Use **Allow all permissions** in the popup to grant every optional permission at once, or **Settings → Permissions** to review or revoke access. Cookie Manager requests cookies and the current site, History Cleaner requests history, and Focus notifications can be enabled separately. Page actions can use temporary toolbar access. Automatic Dark Mode and Popup Blocker can run on selected sites. A custom User-Agent profile requires access to HTTP and HTTPS websites.
- **Browser data:** History Cleaner searches and deletes matching entries locally. WebGrenade sends no developer telemetry.
- **External services:** Shortening, feed loading, lyrics, reverse image search and, in Firefox, a configured media provider share the information required for the selected action. See the [Privacy Policy](PRIVACY.md) for recipients and fields.
- **Open Source:** Our code is transparent and available for review.

---

## Local development

Run `npm ci --ignore-scripts --no-audit --no-fund` and `npm run build`. Load `dist/chrome` through Chrome's **Load unpacked** dialog or `dist/firefox/manifest.json` through Firefox's **Load Temporary Add-on** dialog. Edit the authoritative files in `src`, rebuild, reload the extension and run `npm run verify -- --strict`. See [building WebGrenade](docs/DEVELOPMENT.md) and [testing](docs/TESTING.md).

## 🤝 Contributing & Support

WebGrenade is open source. Contributions are welcome! If you find a bug or have a feature request, please [open an issue](https://github.com/MacallanTheRoot/webgrenade/issues).

**Developer:** [MacallanTheRoot](https://github.com/MacallanTheRoot)  
**License:** MIT

<br><br>

---

<a name="tr"></a>
# 💣 WebGrenade v4.3.1
### Birleşik İleri Düzey Kullanıcı Araç Seti

![Version](https://img.shields.io/badge/version-4.3.1-orange?style=for-the-badge&logo=google-chrome)
![Manifest](https://img.shields.io/badge/manifest-v3-green?style=for-the-badge&logo=webcomponents)
![License](https://img.shields.io/badge/license-MIT-orange?style=for-the-badge)
![Browser Support](https://img.shields.io/badge/browsers-chrome%20%7C%20firefox-blueviolet?style=for-the-badge)
[![Firefox Eklentisi](https://img.shields.io/badge/Firefox-Eklentiyi%20Al-FF6611?style=for-the-badge&logo=firefox-browser)](https://addons.mozilla.org/tr/firefox/addon/webgrenade/)

---

Web geliştiricileri, QA test uzmanları ve ileri düzey kullanıcılar için tasarlanan kapsamlı tarayıcı araç seti **WebGrenade**'in resmi deposuna hoş geldiniz. WebGrenade, tarayıcıda çalışan araçları ve isteğe bağlı harici hizmetleri tek bir panoda sunar.

## Geliştirme

Yerel doğrulama, tarayıcı testleri ve imzasız geliştirme paketleri için [test kılavuzuna](docs/TESTING.md) bakın.

## 🛠️ 4.3.1 Sürümünde Neler Var?

WebGrenade, tarama, geliştirme ve test iş akışlarınızı geliştirmek için geniş bir araç yelpazesi sunar. Mevcut pano şu modülleri içerir:

### Ana Modüller
- **📊 Media Center:** Temel tarayıcı araçları ve medya odaklı işlemler için hızlı erişim merkezi.
- **🔗 Link Station:** Seçilen sağlayıcıyla URL kısaltma, çevrimdışı QR kod üretme ve dışa aktarma.
- **🎨 Renk Stüdyosu:** Herhangi bir sayfadan renk seçin, HEX/RGB değerlerini kopyalayın ve paletinizi yönetin.
- **🔐 Güvenlik Merkezi:** Güçlü şifreleri yerelde üretin. Oluşturulan şifreler kaydedilmez.
- **🍪 Çerez Yöneticisi:** Geçerli domain için çerezleri görüntüleyin, düzenleyin, içe/dışa aktarın ve silin.
- **📰 RSS Okuyucu:** Feed aboneliklerini yönetin, öğeleri yenileyin ve kayıtlı kaynakları takip edin.
- **🛠️ Utilities:** Aşağıdaki gelişmiş araçları tek bir bölümden açıp kapatın.
- **⚙️ Ayarlar:** İzinleri inceleyin, User-Agent profili seçin ve isteğe bağlı medya sağlayıcısını yapılandırın.

### Pano İçindeki Araçlar
- **🌙 Dark Mode:** Desteklenen sayfalarda daha temiz ve yüksek kontrastlı görünüm sağlayın.
- **🛡️ Sağ Tık Kilidi Açıcı:** Yaygın sağ tık ve kopyalama kısıtlamalarını kaldırın.
- **📺 Picture-in-Picture:** Desteklenen video oynatıcıları diğer pencerelerin üstünde yüzdürün.
- **📝 Markdown Copier:** Geçerli sayfanın başlığını ve URL'sini markdown formatında kopyalayın.
- **📒 Quick Notes / Scratchpad:** Otomatik kayıt ve markdown ekleme destekli yerel not alanı kullanın.
- **🚫 Popup Blocker:** Overlay, popup ve agresif modal kesintilerini engelleyin.
- **🚫 Ad Blocker:** Güvenilen siteler dışında [EasyList](https://easylist.to/)'ten alınan 52.000'den fazla reklam adresine giden istekleri engelleyin. YouTube video reklamları gibi sitenin kendi sunduğu reklamlar kapsam dışıdır.
- **🍅 Focus Mode + Site Blocker:** Seçilen siteleri engellerken Pomodoro tarzı zamanlayıcı çalıştırın.
- **🗑️ Page Cleaner:** Reklamlar ve kenar çubukları gibi dikkat dağıtıcı öğeleri gizleyin.
- **💣 History Cleaner:** Geçmiş kayıtlarını domain veya URL kapsamına göre temizleyin.
- **🪄 Fake Input Filler:** UI ve QA akışları için test verileriyle formları doldurun.

### Davranış ve Mimari
- **Manifest V3 mimarisi:** Chrome ve Firefox için ayrı derlemeler ve desteklenen yerlerde service worker tabanlı arka plan işleyişi.
- **Yerel öncelikli kayıt:** Tercihler, paletler, notlar, feed'ler ve diğer durum bilgileri `chrome.storage.local` içinde tutulur.
- **Modüller arası entegrasyon:** Quick Notes, kopyalanan markdown içeriğini dinler; Focus Mode zamanlayıcı ile site engellemesini eş zamanlı tutar.
- **Tarayıcıya özel uyarlamalar:** Renk seçimi, zamanlayıcı davranışı ve arka plan çalışması Chrome ve Firefox farklarına göre uyarlanır.

---

## 📸 Ekran Görüntüleri

<p align="center">
  <img src="screenshots/mediacenter.png" alt="WebGrenade Ana Pano" width="700">
  <br>
  <em>Tüm modüllere hızlı erişim sağlayan ana pano.</em>
</p>

<p align="center">
  <img src="screenshots/colorstudio.png" alt="Renk Stüdyosu Modülü" width="340">
  <img src="screenshots/securityhub.png" alt="Güvenlik Merkezi" width="340">
  <br>
  <em>Solda: Renk Stüdyosu. Sağda: Güvenlik Merkezi (Şifre Üretici).</em>
</p>

---

## 🦊 Firefox Sürümü

WebGrenade'in Firefox sürümü Gecko motoru için optimize edilmiştir. Firefox'un çeşitli tarayıcı API'lerine sunduğu esnek destek sayesinde, bu sürüm bazen deneysel özellik güncellemelerini daha hızlı alabilir.

**Kurulum:**
- [Mozilla Eklenti Mağazasından Kur](https://addons.mozilla.org/tr/firefox/addon/webgrenade/) (Resmi Bağlantı)
- *Veya `about:debugging` üzerinden manuel olarak kurun.*

---

## 🌐 Chrome / Chromium Sürümü (Manifest V3)

Chrome sürümü, Manifest V3 ve bir eklenti service worker’ı kullanır.

**Kurulum:**
- [Chrome Web Mağazasından Kur](https://chromewebstore.google.com/detail/web-grenade/epdkpdpihijpabbjhmfnegfjgaelooeb) (Resmi Bağlantı)
- *Not: Daha katı inceleme süreçleri nedeniyle, güncellemelerin Chrome Web Mağazasında yayınlanması daha uzun sürebilir.*

---

## 🔒 Gizlilik ve Güvenlik

WebGrenade QR kodlarını yerelde üretir. Ayarlar, notlar ve modül durumu tarayıcı profilinde saklanır.

- **İzinler:** Tüm isteğe bağlı izinleri popup'taki **Allow all permissions** ile bir kerede verebilirsiniz. Erişimi **Settings → Permissions** bölümünden inceleyebilir ve geri alabilirsiniz. Çerez Yöneticisi, çerez ve geçerli site erişimini ister. Geçmiş Temizleyici ve Odak bildirimleri ayrı izinlerle açılır. Araç çubuğu geçici sekme erişimi sağlar. Otomatik karanlık mod ve açılır pencere engelleme seçili sitelerde çalışabilir. Özel User-Agent profili HTTP ve HTTPS sitelerine erişim gerektirir.
- **Tarayıcı verileri:** Geçmiş Temizleyici eşleşen kayıtları yerelde arar ve siler. WebGrenade geliştiriciye telemetri göndermez.
- **Harici hizmetler:** Bağlantı kısaltma, besleme yükleme, şarkı sözü, tersine görsel arama ve medya sağlayıcıları, seçilen işlem için gereken bilgileri paylaşır. Alıcılar ve gönderilen alanlar [Gizlilik Politikamızda](PRIVACY.md) açıklanır.
- **Açık Kaynak:** Kodumuz şeffaftır ve herkesin incelemesine açıktır.

---

## Yerel geliştirme

`npm ci --ignore-scripts --no-audit --no-fund` ve `npm run build` komutlarını çalıştırın. Chrome'da `dist/chrome` dizinini, Firefox'ta `dist/firefox/manifest.json` dosyasını yükleyin. Kaynakları `src` altında düzenleyin, yeniden derleyin ve `npm run verify -- --strict` ile doğrulayın. [Derleme ve katkı kılavuzu](docs/DEVELOPMENT.md).

## 🤝 Katkıda Bulunma ve Destek

WebGrenade açık kaynaklı bir projedir. Katkılarınızı bekliyoruz! Bir hata bulursanız veya yeni bir özellik isteğiniz varsa, lütfen [bir issue açın](https://github.com/MacallanTheRoot/webgrenade/issues).

**Geliştirici:** [MacallanTheRoot](https://github.com/MacallanTheRoot)  
**Lisans:** MIT
