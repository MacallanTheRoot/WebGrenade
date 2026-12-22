globalThis.WGQR = (() => {
  // Version 40-L holds 2,953 bytes in byte mode. Bound work before encoding.
  const maxBytes = 2953;

  class InputError extends Error {}

  function render(text) {
    if (typeof text !== 'string' || !text) throw new InputError('Enter text or a URL to generate a QR code.');
    const encoder = new TextEncoder();
    if (text.length > maxBytes || encoder.encode(text).length > maxBytes) {
      throw new InputError('This text is too long for a QR code.');
    }

    qrcode.stringToBytes = value => encoder.encode(value);
    const code = qrcode(0, 'L');
    code.addData(text, 'Byte');
    code.make();
    const modules = code.getModuleCount();
    const canvas = document.createElement('canvas');
    const scale = Math.floor(400 / (modules + 8));
    canvas.width = canvas.height = 400;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'QR Code');
    const context = canvas.getContext('2d');
    const offset = Math.floor((canvas.width - modules * scale) / 2);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#000';
    for (let row = 0; row < modules; row++) {
      for (let column = 0; column < modules; column++) {
        if (code.isDark(row, column)) context.fillRect(offset + column * scale, offset + row * scale, scale, scale);
      }
    }
    return canvas;
  }

  return Object.freeze({ render, InputError });
})();
