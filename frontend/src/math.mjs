import { marked } from "marked";
import DOMPurify from "dompurify";
import katex from "katex";

const bareMath = /\\(?:(?:[dt]?frac)(?:\{(?:[^{}\n]|\{[^{}\n]*\})*\}){2}|(?:sqrt|text|mathrm|mathbf|mathbb|vec|hat|bar|overline)\{(?:[^{}\n]|\{[^{}\n]*\})*\}|(?:alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|tau|phi|varphi|psi|omega|Gamma|Delta|Theta|Lambda|Pi|Sigma|Phi|Psi|Omega|times|cdot|div|pm|mp|approx|ne|neq|leq?|geq?|infty|in|notin|subseteq?|cup|cap|to|Rightarrow|partial|nabla|sum|prod|int)(?![a-zA-Z]))(?:[_^](?:\{[^{}\n]*\}|[a-zA-Z0-9]))*/g;
const mathTokens = new RegExp([
  /^ {0,3}(?<fence>\x60{3,}|~{3,})[ \t]*(?<language>[\w+-]*)[^\n]*\n(?<fenced>[\s\S]*?)(?:^ {0,3}\k<fence>[ \t]*$|(?![\s\S]))/,
  /(?<tick>\x60+)(?<code>[^\n]*?)\k<tick>/,
  /(?<!\\)\$\$(?<blockDollar>[\s\S]+?)(?<!\\)\$\$/,
  /\\\[(?<blockBracket>[\s\S]+?)\\\]/,
  /\\\((?<inlineBracket>[\s\S]+?)\\\)/,
  /(?<![\\$])\$(?![\s$])(?<inlineDollar>(?:\\[^\n]|[^$\n])+?)(?<!\s)\$(?![\d$])/,
  /(?<blockEnv>\\begin\{(?<env>equation\*?|align\*?|alignat\*?|gather\*?|multline\*?|aligned|gathered|cases|[bBpvV]?matrix|split)\}[\s\S]+?\\end\{\k<env>\})/,
  /(?:\\\(|\\\[|\$\$)(?<incomplete>[^\n]*)$/,
  /(?<![\\$])\$(?<incompleteInline>(?:\\[a-zA-Z][^$\n]*|[A-Za-z0-9][^$\n]*[=^_][^$\n]*))$/,
  /^(?<bareLine>[ \t]*[^$\\\n]*(?:\\(?:frac|dfrac|tfrac|sum|prod|int|lim|sqrt|partial|nabla|mathbf|mathbb)\b)[^$\n]*)$/,
  new RegExp("(?<bare>" + bareMath.source + ")"),
  /(?<![\w])(?<bareNotation>[A-Za-z](?:[_^](?:\{[^{}\n]*\}|[A-Za-z0-9]))+)(?!\w)/,
  /(?<bareIncomplete>\\(?:frac|dfrac|tfrac|sqrt|overline|begin)(?![a-zA-Z])[^$\n]*)/,
].map((pattern) => pattern.source).join("|"), "gm");

const likelyMath = /\\(?:[a-zA-Z]+|[\[\]()])|\b[\dA-Za-z][_^][\w{]|\b\w+\s*=\s*[\w(]/;
let mathJax;

function loadFallback() {
  if (mathJax) return mathJax;
  mathJax = new Promise((resolve, reject) => {
    window.MathJax = {
      startup: { typeset: false },
      options: { enableMenu: false },
      svg: { fontCache: "none" },
      tex: { packages: { "[-]": ["noundefined", "noerrors", "require", "autoload", "html"] }, maxBuffer: 8192 },
    };
    const script = document.createElement("script");
    script.src = "/vendor/mathjax/tex-svg-full.js";
    script.onload = () => window.MathJax.startup.promise.then(() => resolve(window.MathJax), reject);
    script.onerror = reject;
    document.head.append(script);
  });
  return mathJax;
}

function normalize(expression) {
  return expression.trim()
    .replace(/^\\\(|\\\)$/g, "")
    .replace(/^\\\[|\\\]$/g, "")
    .replace(/^(?:\$\$|\$)|(?:\$\$|\$)$/g, "")
    .replace(/\\(?:begin|end)\{equation\*?\}/g, "")
    .replace(/\\(begin|end)\{align\*?\}/g, "\\$1{aligned}")
    .replace(/\\(begin|end)\{gather\*?\}/g, "\\$1{gathered}")
    .replace(/\\(begin|end)\{split\}/g, "\\$1{aligned}")
    .replace(/\\(?:dfrac|tfrac)\b/g, "\\frac")
    .trim();
}

function markUnavailable(element) {
  element.classList.add("math-unavailable");
  element.textContent = "〔公式格式不完整〕";
}

function drawMath(element, { expression, display, incomplete }, final) {
  element.className = "math-rendered";
  element.dataset.display = display;
  const tex = normalize(expression);
  if (incomplete && !final) return;
  if (!tex || tex.length > 8000) {
    if (final) markUnavailable(element);
    return;
  }
  try {
    katex.render(tex, element, { displayMode: display, throwOnError: true, strict: "ignore", trust: false, maxExpand: 150, maxSize: 30 });
    return;
  } catch {
    element.replaceChildren();
  }
  if (!final) return;
  void loadFallback().then(async (engine) => {
    if (!element.isConnected) return;
    const rendered = await engine.tex2svgPromise(tex, { display });
    const svg = rendered.querySelector("svg");
    if (!svg || svg.querySelector("[data-mml-node='merror']")) throw new Error("Invalid TeX");
    element.innerHTML = DOMPurify.sanitize(svg.outerHTML, {
      USE_PROFILES: { svg: true },
      FORBID_TAGS: ["a", "image", "foreignObject", "style", "use"],
      FORBID_ATTR: ["href", "xlink:href"],
    });
  }).catch(() => {
    if (element.isConnected) markUnavailable(element);
  });
}

function renderTokens(element, prefix, formulas, final) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.data.includes(prefix)) nodes.push(node);
  }
  const pattern = new RegExp(prefix + "(\\d+)END", "g");
  for (const node of nodes) {
    const output = document.createDocumentFragment();
    const placeholders = [];
    let cursor = 0;
    for (const match of node.data.matchAll(pattern)) {
      output.append(node.data.slice(cursor, match.index));
      const placeholder = document.createElement("span");
      placeholders.push([placeholder, formulas[Number(match[1])]]);
      output.append(placeholder);
      cursor = match.index + match[0].length;
    }
    output.append(node.data.slice(cursor));
    node.replaceWith(output);
    for (const [target, formula] of placeholders) drawMath(target, formula, final);
  }
}

export function paintAnswer(element, source, { final = false } = {}) {
  element.dataset.waiting = "false";
  const prefix = "MATH" + crypto.randomUUID().replaceAll("-", "") + "PART";
  const formulas = [];
  const store = (expression, display = false, incomplete = false) => {
    formulas.push({ expression, display, incomplete });
    return prefix + (formulas.length - 1) + "END";
  };
  const markdown = source.replace(mathTokens, (...match) => {
    const raw = match[0];
    const groups = match.at(-1);
    if (groups.fence) {
      return /^(?:math|latex|tex)$/i.test(groups.language) || (!groups.language && likelyMath.test(groups.fenced))
        ? "\n\n" + store(groups.fenced, true) + "\n\n" : raw;
    }
    if (groups.tick) return likelyMath.test(groups.code) && !/[;\x60]/.test(groups.code) ? store(groups.code) : raw;
    if (groups.bareLine) {
      const line = groups.bareLine.trim();
      const words = line.replace(/\\[a-zA-Z]+/g, "").match(/\b[A-Za-z]{3,}\b/g) || [];
      const hasProse = words.some((word) => !/^(?:sin|cos|tan|log|lim|max|min|mod|det|exp|sup|inf|arcsin|arccos|arctan)$/.test(word));
      if (!hasProse && !/[^\x00-\x7f]/.test(line) && !/^(?:[-+*>#]|\d+[.)])\s/.test(line)) return store(line, true);
      return groups.bareLine.replace(bareMath, (tex) => store(tex));
    }
    const block = groups.blockDollar ?? groups.blockBracket ?? groups.blockEnv;
    if (block !== undefined) return store(block, true);
    if (groups.incomplete !== undefined) return store(groups.incomplete, raw.startsWith("$$") || raw.startsWith("\\["), true);
    if (groups.incompleteInline !== undefined || groups.bareIncomplete !== undefined) return store(groups.incompleteInline ?? groups.bareIncomplete, false, true);
    return store(groups.inlineBracket ?? groups.inlineDollar ?? groups.bare ?? groups.bareNotation);
  });
  element.innerHTML = DOMPurify.sanitize(marked.parse(markdown), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["img", "video", "audio", "form", "style", "input", "button"],
    FORBID_ATTR: ["style"],
  });
  renderTokens(element, prefix, formulas, final);
}
