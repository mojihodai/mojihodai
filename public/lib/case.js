// 同じつづりを使う普通の英単語がある名前は、日本語で単独のときだけ。
const names = list(`
  iPhone iPad iPod iOS iPadOS macOS watchOS tvOS visionOS MacBook iMac AirPods
  AirTag FaceTime iMessage iCloud iTunes Siri CarPlay HomePod iMovie
  YouTube YouTuber YouTubeMusic Google Gmail ChromeOS Chromebook Chromecast
  AndroidStudio GooglePlay GoogleDrive GoogleMaps GoogleMeet GoogleDocs AdSense
  Microsoft OneDrive PowerPoint LinkedIn Xbox Minecraft Skype
  GitHub GitLab Bitbucket StackOverflow JavaScript TypeScript NodeJS ReactNative
  NextJS VueJS WebAssembly PostgreSQL MySQL SQLite MongoDB Kubernetes
  WordPress Cloudflare Netlify Vercel Supabase Firebase Redis Ubuntu Linux
  Debian OpenAI ChatGPT GPT Claude Anthropic DeepSeek
  Midjourney HuggingFace NVIDIA Qualcomm
  TikTok Instagram Facebook Twitter WhatsApp WeChat Snapchat Spotify Netflix
  Pinterest Reddit Tumblr Bluesky Mastodon PayPal PayPay Rakuten
  Mercari Yahoo Wikipedia Wikimedia Adobe Photoshop Lightroom
  InDesign AfterEffects PremierePro Canva Figma Miro Trello Dropbox
  Evernote OneNote Chatwork Salesforce Shopify HubSpot
  Bluetooth WiFi Wi-Fi AirDrop AirPlay eSIM eBook microSD DisplayPort
  WebRTC WebP OpenGL DirectX LaTeX TeX NumPy PyTorch TensorFlow OpenCV
`);
const local = list(`
  LINE Mac Apple Zoom Slack Word Excel Teams X Windows Android Chrome Safari
  Edge Amazon Meta Notion Discord Signal Java Python Rust Swift React
  Unity Unreal Blender Pages Numbers Watch Drive Meet Maps Office Surface Intel
  Switch Threads Medium Square Stripe Box Brave Opera Kindle Outlook Gemini
  Copilot Codex Perplexity Illustrator Acrobat Keynote Docker Backlog
`);
const units = list(`
  km cm mm nm kg mg g mL dL kL L m s ms ns min h ha kmh mph rpm kcal
  Hz kHz MHz GHz THz kW MW kWh Wh mAh mA mV dB dBm Pa kPa hPa MPa mmHg
  KB MB GB TB PB kbps Mbps Gbps dpi fps px pt pH
`);
const common = new Set(`
  a an the to in on at by as of or if so for and but nor with from into than
  that this it its he she his her him we us our you your my me mine they them
  what why who how when here then now soon no yes not all any some much many
  is am are was were be been has have had do does did can may must will just
  up down out over off too more most very only also yet each per via vs etc
  go get got give make made take come like love know see say want need feel
  try let use used work play call find look read live help send run put keep
  one two four five six nine ten day time year week last next best good bad
  new old big end free open home back top high low red blue real cool nice
  hi hey bye well dear fine thank test file data name code link site
  web app mail blog post note user news book shop set show game team chat
  map pro plus max air mini net com sale plan log page menu food car bus
`.trim().split(/\s+/));

function list(text) {
  return new Map(text.trim().split(/\s+/).map(s => [s.toLowerCase(), s]));
}

function spelling(key, isolated) {
  if (names.has(key)) return names.get(key);
  const model = /^(iphone|ipad|ipod|ios|macbook|windows|chatgpt|gpt)(\d+)((?:pro|max|plus|air|mini)*)$/.exec(key);
  if (model && (isolated || names.has(model[1]))) return (names.get(model[1]) || local.get(model[1])) + model[2] + model[3].replace(/pro|max|plus|air|mini/g, s => s[0].toUpperCase() + s.slice(1));
  if (!isolated) return;
  if (local.has(key)) return local.get(key);
  // 単独の1文字は変数や記号とも区別できない。数字に続く単位だけは扱う。
  if (key.length === 1 || common.has(key) || /^\d+(st|nd|rd|th)$/.test(key)) return;
  // 2つの数値が空白なしで続いても、数値の後ろの単位は保つ。
  const measure = /^(\d+)([a-z]+)(\d*)$/.exec(key);
  if (measure && units.has(measure[2])) return measure[1] + units.get(measure[2]) + measure[3];
  if (units.has(key)) return units.get(key);
  // 型番は短い英字と数字の組み合わせだけ。長い英字を含むものは、知らない名前として残す。
  if (/^[a-z]{2,4}$/.test(key) || (/\d/.test(key) && !/[a-z]{5}/.test(key))) return key.toUpperCase();
}

const japanese = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
const latin = /[a-z]/i;
// カタカナと組になって決まる表記。
const joined = /^(?:[ty]シャツ|eメール|vsコード)/i;

function neighbor(text, i, step) {
  while (i >= 0 && i < text.length && /['",:;()\s-]/.test(text[i])) i += step;
  return latin.test(text[i] || "");
}

const address = /@|:\/\/|[a-z0-9-]\.[a-z]|www\./i;
const narrow = text => text.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

// 「?」「!」で文が切れても、URL の続きは変えない。
export function addressContinues(text, inAddress) {
  if (!/[?!]$/.test(text)) return false;
  const part = narrow(text).match(/[!-~]+$/)?.[0];
  return !!part && ((inAddress && part.length === text.length) || address.test(part));
}

// 位置を保つため、全角は判定のときだけ半角にする。
export function letterCase(text, inAddress = false) {
  const plain = narrow(text);
  if (!latin.test(plain)) return text;
  const ja = japanese.test(plain);
  // アドレスはパスやクエリを含むまとまりごと読み飛ばす。
  const out = text.split("");
  for (const { 0: part, index: start } of plain.matchAll(/[!-~]+/g)) {
    if ((!start && inAddress) || address.test(part) || /(?:^|\D)802\.\d+[a-z]/i.test(part)) continue;
    for (const { 0: word, index: i } of part.matchAll(/wi-fi(?![a-z0-9])|[a-z0-9]+/gi)) {
      const at = start + i, end = at + word.length;
      if (!latin.test(word)) continue;
      const adjacent = neighbor(plain, at - 1, -1) || neighbor(plain, end, 1);
      const target = !adjacent && joined.test(plain.slice(at)) ? word.toUpperCase() : spelling(word.toLowerCase(), ja && !adjacent);
      if (!target) continue;
      for (let j = at; j < end; j++) {
        if (latin.test(plain[j])) out[j] = /[A-Z]/.test(target[j - at]) ? out[j].toUpperCase() : out[j].toLowerCase();
      }
    }
  }
  return out.join("");
}

// 認識結果の空白は文を組み立てる前に見る。時刻・区切りと元の words はそのまま。
export function caseWords(words, fixed = 0, inAddress = false) {
  if (!words.some(w => /[a-zＡ-Ｚａ-ｚ]/i.test(w.text))) return words;
  let text = "";
  const starts = words.map(w => {
    if (w.space || (!w.join && /[a-z0-9]$/i.test(text) && /^[a-z0-9]/i.test(w.text))) text += " ";
    const at = text.length;
    text += w.text;
    return at;
  });
  const result = letterCase(text, inAddress);
  if (result === text) return words;
  return words.map((w, i) => {
    const next = result.slice(starts[i], starts[i] + w.text.length);
    return i < fixed || next === w.text ? w : { ...w, text: next };
  });
}
