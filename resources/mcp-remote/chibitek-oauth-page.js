import { readFileSync } from "node:fs";

const chibitekLogo = `data:image/png;base64,${readFileSync(new URL("./chibitek-logo.png", import.meta.url)).toString("base64")}`;
const mochiiLogo = `data:image/png;base64,${readFileSync(new URL("./mochii.png", import.meta.url)).toString("base64")}`;

const PRODUCTS = Object.freeze({
  mochii: {
    name: "Mochii",
    eyebrow: "Work, in flow",
    icon: `<img src="${mochiiLogo}" alt="" width="42" height="42">`,
  },
  nexus: {
    name: "Nexus",
    eyebrow: "Knowledge, connected",
    icon: '<span class="nexus-mark" aria-hidden="true">N</span>',
  },
});

function productFor(value) {
  return PRODUCTS[String(value).toLowerCase()] ?? PRODUCTS.nexus;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function page({ brand, failed = false, detail = "" }) {
  const product = productFor(brand);
  const title = failed ? "Connection needs attention" : "You’re connected";
  const safeDetail = failed
    ? escapeHtml(detail || "The secure sign-in could not be completed. Return to Atomic and try again.")
    : `${product.name} is securely connected to Atomic and ready to work.`;
  const status = failed ? "Connection incomplete" : "Secure connection complete";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
  <title>${title} | ${product.name} + Atomic</title>
  <style>
    :root { color-scheme: light; font-family: 'Brandon Grotesque', Raleway, Montserrat, Avenir, 'Segoe UI', sans-serif; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      color: #004f71;
      background: #f1e6b2;
      background-image:
        radial-gradient(circle at 16% 16%, rgba(0,179,152,.16), transparent 28rem),
        radial-gradient(circle at 88% 82%, rgba(242,169,0,.18), transparent 24rem);
    }
    body::before {
      content: '';
      position: fixed;
      inset: 0;
      pointer-events: none;
      opacity: .18;
      background-image: radial-gradient(rgba(0,79,113,.32) .75px, transparent .75px);
      background-size: 20px 20px;
      mask-image: linear-gradient(to bottom, black, transparent 80%);
    }
    main {
      position: relative;
      display: grid;
      place-items: center;
      min-height: 100vh;
      padding: 32px 20px;
    }
    .card {
      width: min(100%, 620px);
      overflow: hidden;
      border: 1px solid rgba(0,79,113,.14);
      border-radius: 28px;
      background: rgba(255,255,255,.9);
      box-shadow: 0 28px 80px rgba(0,79,113,.18), 0 3px 12px rgba(0,79,113,.08);
      backdrop-filter: blur(14px);
    }
    .accent { height: 7px; background: linear-gradient(90deg, #004f71 0 38%, #00b398 38% 70%, #f2a900 70% 86%, #cf4520 86%); }
    .content { padding: clamp(28px, 7vw, 56px); text-align: center; }
    .company {
      display: inline-flex;
      align-items: flex-end;
      gap: 9px;
      margin-bottom: 36px;
    }
    .company img { display: block; width: 168px; height: auto; }
    .company span { margin-bottom: 4px; color: #626365; font-size: 10px; font-weight: 800; letter-spacing: .19em; }
    .product {
      display: inline-flex;
      align-items: center;
      gap: 12px;
      margin: 0 auto 30px;
      padding: 8px 15px 8px 8px;
      border: 1px solid rgba(0,79,113,.12);
      border-radius: 999px;
      background: #fff;
      box-shadow: 0 8px 22px rgba(0,79,113,.08);
      text-align: left;
    }
    .product img, .nexus-mark { border-radius: 13px; }
    .nexus-mark {
      display: grid;
      place-items: center;
      width: 42px;
      height: 42px;
      color: white;
      background: #004f71;
      font-size: 21px;
      font-weight: 900;
    }
    .product-copy { display: grid; gap: 1px; }
    .product-name { color: #004f71; font-size: 16px; font-weight: 850; letter-spacing: -.01em; }
    .product-eyebrow { color: #626365; font-size: 11px; font-weight: 650; letter-spacing: .045em; }
    .signal {
      display: grid;
      place-items: center;
      width: 82px;
      height: 82px;
      margin: 0 auto 24px;
      border-radius: 50%;
      color: white;
      background: ${failed ? "#cf4520" : "#00b398"};
      box-shadow: 0 0 0 11px ${failed ? "rgba(207,69,32,.11)" : "rgba(0,179,152,.11)"};
    }
    .signal svg { width: 38px; height: 38px; }
    h1 { margin: 0; color: #004f71; font-size: clamp(34px, 8vw, 50px); line-height: .98; letter-spacing: -.045em; }
    .detail { max-width: 430px; margin: 20px auto 0; color: #626365; font-size: 17px; line-height: 1.6; }
    .status {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      margin-top: 28px;
      padding: 8px 12px;
      border-radius: 999px;
      color: #004f71;
      background: rgba(0,179,152,.1);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: .035em;
      text-transform: uppercase;
    }
    .status::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: ${failed ? "#cf4520" : "#00b398"}; }
    .rule { width: 100%; height: 1px; margin: 34px 0 24px; background: rgba(0,79,113,.1); }
    .close-copy { margin: 0; color: #939597; font-size: 13px; line-height: 1.5; }
    button {
      margin-top: 16px;
      border: 0;
      border-radius: 12px;
      padding: 11px 18px;
      color: white;
      background: #004f71;
      font: inherit;
      font-size: 14px;
      font-weight: 800;
      cursor: pointer;
    }
    button:hover { background: #00668d; }
    button:focus-visible { outline: 3px solid #f2a900; outline-offset: 3px; }
    @media (max-width: 480px) {
      main { padding: 14px; }
      .card { border-radius: 22px; }
      .company { margin-bottom: 28px; }
      .company img { width: 144px; }
    }
    @media (prefers-reduced-motion: reduce) { * { scroll-behavior: auto !important; } }
  </style>
</head>
<body>
  <main>
    <section class="card" aria-labelledby="page-title">
      <div class="accent" aria-hidden="true"></div>
      <div class="content">
        <div class="company"><img src="${chibitekLogo}" alt="Chibitek"><span>LABS</span></div>
        <div class="product">
          ${product.icon}
          <span class="product-copy"><span class="product-name">${product.name}</span><span class="product-eyebrow">${product.eyebrow}</span></span>
        </div>
        <div class="signal" aria-hidden="true">
          ${failed
            ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M12 8v5m0 3h.01"/><circle cx="12" cy="12" r="9"/></svg>'
            : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6.5 12.5 3.5 3.5 7.5-8"/></svg>'}
        </div>
        <h1 id="page-title">${title}</h1>
        <p class="detail">${safeDetail}</p>
        <div class="status">${status}</div>
        <div class="rule" aria-hidden="true"></div>
        <p class="close-copy">You can close this window and return to Atomic.</p>
        <button type="button" onclick="window.close()">Close window</button>
      </div>
    </section>
  </main>
  ${failed ? "" : "<script>setTimeout(() => window.close(), 1400);</script>"}
</body>
</html>`;
}

export function chibitekOAuthSuccessPage(brand) {
  return page({ brand });
}

export function chibitekOAuthErrorPage(brand, detail) {
  return page({ brand, failed: true, detail });
}
