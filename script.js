(() => {
  "use strict";

  /* ================= Helpers & elements ================= */
  const $ = (id) => document.getElementById(id);
  const card = $("card");
  const exprEl = $("expr");
  const resultEl = $("result");
  const angleBadge = $("angleBadge");
  const memBadge = $("memBadge");
  const angleKey = $("angleKey");
  const secondBtn = document.querySelector('[data-act="second"]');
  const toastEl = $("toast");
  const toolsPanel = $("toolsPanel");
  const toolSelect = $("toolSelect");
  const toolForm = $("toolForm");
  const toolResults = $("toolResults");
  const historyDrawer = $("historyDrawer");
  const settingsDrawer = $("settingsDrawer");
  const historyList = $("historyList");

  class CalcError extends Error {}

  /* ================= State & storage ================= */
  const STORE_KEY = "calc.v1";
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
    } catch {
      return {};
    }
  })();

  const S = {
    expr: "",
    exprShown: "",
    justEvaluated: false,
    rawResult: 0,
    preview: "0",
    error: null,
    ans: Number(saved.ans) || 0,
    memory: Number(saved.memory) || 0,
    angle: saved.angle === "RAD" ? "RAD" : "DEG",
    second: false,
    history: Array.isArray(saved.history) ? saved.history : [],
    settings: {
      theme:
        saved.theme ||
        (window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"),
      locale: saved.locale || "en-US",
      haptics: !!saved.haptics,
    },
  };

  function save() {
    try {
      localStorage.setItem(
        STORE_KEY,
        JSON.stringify({
          theme: S.settings.theme,
          locale: S.settings.locale,
          haptics: S.settings.haptics,
          angle: S.angle,
          history: S.history,
          memory: S.memory,
          ans: S.ans,
        }),
      );
    } catch {
      /* storage unavailable – ignore */
    }
  }

  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 1600);
  }

  /* ================= Number formatting ================= */
  function rawNum(n) {
    let s = String(parseFloat(Number(n).toPrecision(15)));
    if (s.includes("e")) s = s.replace("e", "E");
    if (s[0] === "-") s = "−" + s.slice(1);
    return s;
  }

  function fmt(n) {
    if (!Number.isFinite(n)) return String(n);
    if (n === 0) return "0";
    const abs = Math.abs(n);
    if (abs >= 1e15 || abs < 1e-9) {
      return n.toExponential(9).replace(/\.?0+e/, "e");
    }
    return new Intl.NumberFormat(S.settings.locale, {
      maximumFractionDigits: 10,
    }).format(n);
  }

  // Format a number the user is still typing (keeps trailing "." and zeros)
  function formatTyping(s) {
    const neg = s.startsWith("−");
    const body = neg ? s.slice(1) : s;
    const [i, f] = body.split(".");
    let ip = i || "0";
    try {
      ip = new Intl.NumberFormat(S.settings.locale).format(BigInt(ip));
    } catch {
      /* keep as is */
    }
    return (neg ? "−" : "") + ip + (f !== undefined ? "." + f : "");
  }

  const pretty = (s) => s.replace(/([\d)!%πe]|Ans)([+−×÷^])/g, "$1 $2 ");

  /* ================= Expression engine ================= */
  const FN_NAMES = [
    "asin",
    "acos",
    "atan",
    "sinh",
    "cosh",
    "tanh",
    "sin",
    "cos",
    "tan",
    "log2",
    "log",
    "ln",
    "abs",
    "floor",
    "ceil",
    "round",
    "√",
    "∛",
  ];

  function tokenize(src) {
    const t = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === " ") {
        i++;
        continue;
      }
      const rest = src.slice(i);
      let m = /^(\d+\.?\d*|\.\d+)(E[+\-−]?\d+)?/.exec(rest);
      if (m) {
        t.push({ t: "num", v: Number(m[0].replace("−", "-")) });
        i += m[0].length;
        continue;
      }
      if (rest.startsWith("mod")) {
        t.push({ t: "op", v: "mod" });
        i += 3;
        continue;
      }
      if (rest.startsWith("Ans")) {
        t.push({ t: "const", v: "Ans" });
        i += 3;
        continue;
      }
      const fn = FN_NAMES.find((n) => rest.startsWith(n));
      if (fn) {
        t.push({ t: "fn", v: fn });
        i += fn.length;
        continue;
      }
      if (c === "π" || c === "e") {
        t.push({ t: "const", v: c });
        i++;
        continue;
      }
      if ("+−×÷^".includes(c)) {
        t.push({ t: "op", v: c });
        i++;
        continue;
      }
      if (c === "(" || c === ")") {
        t.push({ t: "paren", v: c });
        i++;
        continue;
      }
      if (c === "!" || c === "%") {
        t.push({ t: "post", v: c });
        i++;
        continue;
      }
      throw new CalcError("Invalid expression");
    }
    return t;
  }

  const clean = (v) => (Math.abs(v) < 1e-15 ? 0 : v);

  function factorial(x) {
    if (!Number.isInteger(x) || x < 0) throw new CalcError("Invalid input");
    if (x > 170) throw new CalcError("Overflow");
    let r = 1;
    for (let i = 2; i <= x; i++) r *= i;
    return r;
  }

  function power(b, e) {
    if (b === 0 && e < 0) throw new CalcError("Can't divide by zero");
    const r = Math.pow(b, e);
    if (Number.isNaN(r)) throw new CalcError("Invalid input");
    return r;
  }

  function applyFn(name, x) {
    const deg = S.angle === "DEG";
    const toRad = (v) => (deg ? (v * Math.PI) / 180 : v);
    const fromRad = (v) => (deg ? (v * 180) / Math.PI : v);
    const bad = () => {
      throw new CalcError("Invalid input");
    };
    switch (name) {
      case "sin":
        return clean(Math.sin(toRad(x)));
      case "cos":
        return clean(Math.cos(toRad(x)));
      case "tan":
        if (Math.abs(Math.cos(toRad(x))) < 1e-12)
          throw new CalcError("Undefined");
        return clean(Math.tan(toRad(x)));
      case "asin":
        if (Math.abs(x) > 1) bad();
        return clean(fromRad(Math.asin(x)));
      case "acos":
        if (Math.abs(x) > 1) bad();
        return clean(fromRad(Math.acos(x)));
      case "atan":
        return clean(fromRad(Math.atan(x)));
      case "sinh":
        return Math.sinh(x);
      case "cosh":
        return Math.cosh(x);
      case "tanh":
        return Math.tanh(x);
      case "log2":
        if (x <= 0) bad();
        return Math.log2(x);
      case "ln":
        if (x <= 0) bad();
        return Math.log(x);
      case "log":
        if (x <= 0) bad();
        return Math.log10(x);
      case "abs":
        return Math.abs(x);
      case "floor":
        return Math.floor(x);
      case "ceil":
        return Math.ceil(x);
      case "round":
        return Math.round(x);
      case "√":
        if (x < 0) bad();
        return Math.sqrt(x);
      case "∛":
        return Math.cbrt(x);
    }
    return bad();
  }

  function evaluate(src) {
    const toks = tokenize(src);
    if (!toks.length) throw new CalcError("Empty expression");
    let p = 0;
    const peek = () => toks[p];
    const isOp = (v) => peek() && peek().t === "op" && peek().v === v;
    const startsPrimary = (t) =>
      t.t === "num" ||
      t.t === "const" ||
      t.t === "fn" ||
      (t.t === "paren" && t.v === "(");
    const closeParen = () => {
      const t = toks[p];
      if (t && t.t === "paren" && t.v === ")") p++;
      else if (p < toks.length) throw new CalcError("Invalid expression");
    };

    function parseExpr() {
      let acc = parseTerm().v;
      while (
        peek() &&
        peek().t === "op" &&
        (peek().v === "+" || peek().v === "−")
      ) {
        const op = toks[p++].v;
        const r = parseTerm();
        const rv = r.pct ? acc * r.v : r.v; // 200 + 10% = 220
        acc = op === "+" ? acc + rv : acc - rv;
      }
      return acc;
    }

    function parseTerm() {
      const first = parseUnary();
      let acc = first.v;
      let multi = false;
      for (;;) {
        const t = peek();
        if (!t) break;
        if (t.t === "op" && (t.v === "×" || t.v === "÷" || t.v === "mod")) {
          p++;
          const r = parseUnary().v;
          multi = true;
          if (t.v === "×") acc *= r;
          else {
            if (r === 0) throw new CalcError("Can't divide by zero");
            acc = t.v === "÷" ? acc / r : acc % r;
          }
        } else if (startsPrimary(t)) {
          acc *= parseUnary().v; // implicit multiplication: 2π, 3(4)
          multi = true;
        } else break;
      }
      return { v: acc, pct: !multi && first.pct };
    }

    function parseUnary() {
      const t = peek();
      if (t && t.t === "op" && (t.v === "−" || t.v === "+")) {
        p++;
        const r = parseUnary();
        return { v: t.v === "−" ? -r.v : r.v, pct: r.pct };
      }
      return parsePower();
    }

    function parsePower() {
      const base = parsePostfix();
      if (isOp("^")) {
        p++;
        const e = parseUnary().v;
        return { v: power(base.v, e), pct: false };
      }
      return base;
    }

    function parsePostfix() {
      let v = parsePrimary();
      let pct = false;
      while (peek() && peek().t === "post") {
        const k = toks[p++].v;
        if (k === "!") {
          v = factorial(v);
          pct = false;
        } else {
          v = v / 100;
          pct = true;
        }
      }
      return { v, pct };
    }

    function parsePrimary() {
      const t = toks[p++];
      if (!t) throw new CalcError("Incomplete expression");
      if (t.t === "num") return t.v;
      if (t.t === "const")
        return t.v === "π" ? Math.PI : t.v === "e" ? Math.E : S.ans;
      if (t.t === "fn") {
        let arg;
        if (peek() && peek().t === "paren" && peek().v === "(") {
          p++;
          arg = parseExpr();
          closeParen();
        } else arg = parsePower().v;
        return applyFn(t.v, arg);
      }
      if (t.t === "paren" && t.v === "(") {
        const v = parseExpr();
        closeParen();
        return v;
      }
      throw new CalcError("Invalid expression");
    }

    const v = parseExpr();
    if (p < toks.length) throw new CalcError("Invalid expression");
    if (Number.isNaN(v)) throw new CalcError("Invalid input");
    if (!Number.isFinite(v)) throw new CalcError("Overflow");
    return parseFloat(v.toPrecision(15));
  }

  const stripTrailingOp = (s) => s.replace(/( mod |[+−×÷^])+$/, "");
  const closeParens = (s) => {
    const open = (s.match(/\(/g) || []).length - (s.match(/\)/g) || []).length;
    return open > 0 ? s + ")".repeat(open) : s;
  };
  const prepared = () => closeParens(stripTrailingOp(S.expr));

  function currentValue() {
    if (S.justEvaluated) return S.rawResult;
    if (!S.expr) return 0;
    try {
      return evaluate(prepared());
    } catch {
      return null;
    }
  }

  /* ================= Rendering ================= */
  function livePreview() {
    if (!S.expr) {
      S.preview = "0";
      return "0";
    }
    if (/^−?[\d.]*$/.test(S.expr) && /\d/.test(S.expr)) {
      S.preview = formatTyping(S.expr);
      return S.preview;
    }
    try {
      S.preview = fmt(evaluate(prepared()));
    } catch {
      /* keep last good preview while the expression is incomplete */
    }
    return S.preview;
  }

  function render() {
    exprEl.textContent = S.justEvaluated
      ? S.exprShown
      : S.expr
        ? pretty(S.expr)
        : "\u00a0";
    exprEl.scrollLeft = exprEl.scrollWidth;

    let text;
    if (S.error) text = S.error;
    else if (S.justEvaluated) text = fmt(S.rawResult);
    else text = livePreview();

    resultEl.textContent = text;
    resultEl.classList.toggle("is-error", !!S.error);
    resultEl.classList.remove("s1", "s2", "s3");
    if (!S.error) {
      if (text.length > 17) resultEl.classList.add("s3");
      else if (text.length > 13) resultEl.classList.add("s2");
      else if (text.length > 9) resultEl.classList.add("s1");
    }
    angleBadge.textContent = S.angle;
    angleKey.textContent = S.angle;
    memBadge.hidden = S.memory === 0;
  }

  /* ================= Key actions ================= */
  const OPERAND_END = /[\d)!%πe]$|Ans$/;
  const operandEnd = () => OPERAND_END.test(S.expr);

  function fresh() {
    if (S.justEvaluated) {
      S.expr = "";
      S.justEvaluated = false;
    }
  }
  function continueFromAns() {
    if (S.justEvaluated) {
      S.expr = rawNum(S.rawResult);
      S.justEvaluated = false;
    }
  }
  function openWrap(prefix) {
    if (S.justEvaluated) {
      S.expr = prefix + rawNum(S.rawResult) + ")";
      S.justEvaluated = false;
    } else S.expr += prefix;
  }
  function insertValue(text) {
    fresh();
    S.expr += text;
  }

  function backspace() {
    continueFromAns();
    if (S.expr.endsWith(" mod ")) S.expr = S.expr.slice(0, -5);
    else if (
      /(asin|acos|atan|sinh|cosh|tanh|sin|cos|tan|log2|log|ln|abs|floor|ceil|round|√|∛)\($/.test(
        S.expr,
      )
    )
      S.expr = S.expr.replace(
        /(asin|acos|atan|sinh|cosh|tanh|sin|cos|tan|log2|log|ln|abs|floor|ceil|round|√|∛)\($/,
        "",
      );
    else if (S.expr.endsWith("Ans")) S.expr = S.expr.slice(0, -3);
    else S.expr = S.expr.slice(0, -1);
  }

  function equals() {
    if (!S.expr || S.justEvaluated) return;
    const closed = prepared();
    let v;
    try {
      v = evaluate(closed);
    } catch (e) {
      S.error = e instanceof CalcError ? e.message : "Error";
      return;
    }
    S.history.unshift({ expr: closed, raw: v });
    if (S.history.length > 50) S.history.length = 50;
    S.ans = v;
    S.rawResult = v;
    S.exprShown = pretty(closed) + " =";
    S.justEvaluated = true;
    save();
    renderHistory();
  }

  function toggleSign() {
    if (S.justEvaluated) {
      S.expr = rawNum(-S.rawResult);
      S.justEvaluated = false;
      return;
    }
    if (!S.expr || /[+−×÷^(]$|mod $/.test(S.expr)) {
      S.expr += "−";
      return;
    }
    const m = /(\d[\d.]*(?:E[+\-]?\d+)?|\.\d+)$/.exec(S.expr);
    if (!m) return;
    const idx = S.expr.length - m[0].length;
    const prev = S.expr[idx - 1];
    const before = S.expr[idx - 2];
    if (
      prev === "−" &&
      (idx - 1 === 0 ||
        /[+−×÷^(]/.test(before) ||
        S.expr.slice(0, idx - 1).endsWith("mod "))
    ) {
      S.expr = S.expr.slice(0, idx - 1) + S.expr.slice(idx);
    } else {
      S.expr = S.expr.slice(0, idx) + "−" + S.expr.slice(idx);
    }
  }

  function memoryAdd(sign) {
    const v = currentValue();
    if (v === null) {
      toast("Nothing to store");
      return;
    }
    S.memory = parseFloat((S.memory + sign * v).toPrecision(15));
    save();
    toast(sign > 0 ? "Added to memory" : "Subtracted from memory");
  }

  function handle(act, val) {
    S.error = null;
    switch (act) {
      case "num": {
        fresh();
        const m = /[\d.]*$/.exec(S.expr)[0];
        if (m.replace(".", "").length >= 15 || S.expr.length > 150) break;
        if (m === "0") S.expr = S.expr.slice(0, -1);
        S.expr += val;
        break;
      }
      case "dot": {
        fresh();
        const m = /[\d.]*$/.exec(S.expr)[0];
        if (m.includes(".")) break;
        S.expr += m === "" ? "0." : ".";
        break;
      }
      case "op":
      case "pow": {
        continueFromAns();
        const op = val === "mod" ? " mod " : val;
        if (S.expr === "") {
          S.expr = op === "−" ? "−" : "Ans" + op;
          break;
        }
        if (S.expr === "−") break;
        if (/\($/.test(S.expr)) {
          if (op === "−") S.expr += "−";
          break;
        }
        const tr = /( mod |[+−×÷^])$/.exec(S.expr);
        if (tr) {
          const base = S.expr.slice(0, -tr[0].length);
          if (base === "" || /\($/.test(base)) break;
          S.expr = base + op;
          break;
        }
        S.expr += op;
        break;
      }
      case "eq":
        equals();
        break;
      case "ac":
        S.expr = "";
        S.justEvaluated = false;
        S.preview = "0";
        S.exprShown = "";
        break;
      case "back":
        backspace();
        break;
      case "pct":
        continueFromAns();
        if (operandEnd()) S.expr += "%";
        break;
      case "fact":
        continueFromAns();
        if (operandEnd()) S.expr += "!";
        break;
      case "powk":
        continueFromAns();
        if (operandEnd()) S.expr += "^" + val;
        break;
      case "sign":
        toggleSign();
        break;
      case "paren":
        if (val === "(") {
          fresh();
          S.expr += "(";
        } else {
          const open =
            (S.expr.match(/\(/g) || []).length -
            (S.expr.match(/\)/g) || []).length;
          if (!S.justEvaluated && open > 0 && !/[+−×÷^(]$|mod $/.test(S.expr))
            S.expr += ")";
        }
        break;
      case "const":
        insertValue(val);
        break;
      case "rand":
        insertValue(String(Math.round(Math.random() * 1e6) / 1e6));
        break;
      case "fn":
        openWrap(val + "(");
        break;
      case "ex":
        openWrap("e^(");
        break;
      case "tenx":
        openWrap("10^(");
        break;
      case "inv":
        continueFromAns();
        if (S.expr === "") S.expr = "1÷(";
        else if (operandEnd()) S.expr = "1÷(" + S.expr + ")";
        break;
      case "second":
        S.second = !S.second;
        applySecond();
        break;
      case "angle":
        S.angle = S.angle === "DEG" ? "RAD" : "DEG";
        save();
        break;
      case "mc":
        S.memory = 0;
        save();
        toast("Memory cleared");
        break;
      case "mr": {
        const t = rawNum(S.memory);
        insertValue(t.startsWith("−") ? "(" + t + ")" : t);
        break;
      }
      case "mplus":
        memoryAdd(1);
        break;
      case "mminus":
        memoryAdd(-1);
        break;
    }
    render();
  }

  function applySecond() {
    document.querySelectorAll("[data-alt-val]").forEach((b) => {
      if (!b.dataset.baseVal) b.dataset.baseVal = b.dataset.val;
      b.dataset.val = S.second ? b.dataset.altVal : b.dataset.baseVal;
      b.textContent = S.second ? b.dataset.altLabel : b.dataset.label;
    });
    secondBtn.classList.toggle("on", S.second);
  }

  /* ================= Pad clicks ================= */
  $("pad").addEventListener("click", (e) => {
    const btn = e.target.closest("button.k");
    if (!btn) return;
    if (S.settings.haptics && navigator.vibrate) navigator.vibrate(8);
    handle(btn.dataset.act, btn.dataset.val);
  });

  /* ================= Mode tabs ================= */
  let toolsReady = false;
  function setMode(mode) {
    card.dataset.mode = mode;
    document
      .querySelectorAll(".tabs button")
      .forEach((b) =>
        b.setAttribute("aria-selected", String(b.dataset.mode === mode)),
      );
    toolsPanel.hidden = mode !== "tools";
    if (mode === "tools" && !toolsReady) {
      initTools();
      toolsReady = true;
    }
  }
  document.querySelector(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-mode]");
    if (b) setMode(b.dataset.mode);
  });

  /* ================= Drawers ================= */
  const drawers = [historyDrawer, settingsDrawer];
  drawers.forEach((d) => {
    d.inert = true;
  });
  function openDrawer(d) {
    drawers.forEach(closeDrawer);
    d.inert = false;
    d.classList.add("open");
    d.setAttribute("aria-hidden", "false");
    const first = d.querySelector("button, input, select");
    if (first) first.focus({ preventScroll: true });
  }
  function closeDrawer(d) {
    d.classList.remove("open");
    d.setAttribute("aria-hidden", "true");
    d.inert = true;
  }
  const anyDrawerOpen = () => drawers.some((d) => d.classList.contains("open"));
  const closeAllDrawers = () => drawers.forEach(closeDrawer);

  $("btnHistory").addEventListener("click", () => {
    renderHistory();
    openDrawer(historyDrawer);
  });
  $("btnSettings").addEventListener("click", () => openDrawer(settingsDrawer));
  document
    .querySelectorAll("[data-close]")
    .forEach((b) => b.addEventListener("click", closeAllDrawers));

  /* ================= History ================= */
  function renderHistory() {
    historyList.replaceChildren();
    if (!S.history.length) {
      const li = document.createElement("li");
      li.className = "hint";
      li.textContent = "No calculations yet.";
      historyList.append(li);
      return;
    }
    S.history.forEach((h) => {
      const li = document.createElement("li");
      li.className = "h-item";
      const e = document.createElement("button");
      e.className = "h-expr";
      e.textContent = pretty(h.expr) + " =";
      e.title = "Load expression";
      e.addEventListener("click", () => {
        S.expr = h.expr;
        S.justEvaluated = false;
        S.error = null;
        closeAllDrawers();
        render();
      });
      const r = document.createElement("button");
      r.className = "h-res";
      r.textContent = fmt(h.raw);
      r.title = "Use result";
      r.addEventListener("click", () => {
        S.expr = rawNum(h.raw);
        S.justEvaluated = false;
        S.error = null;
        closeAllDrawers();
        render();
      });
      li.append(e, r);
      historyList.append(li);
    });
  }
  $("btnClearHistory").addEventListener("click", () => {
    S.history = [];
    save();
    renderHistory();
  });

  /* ================= Copy / paste ================= */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.append(ta);
      ta.select();
      try {
        document.execCommand("copy") ? resolve() : reject();
      } catch (err) {
        reject(err);
      }
      ta.remove();
    });
  }
  function copyResult() {
    const v = currentValue();
    if (v === null || S.error) {
      toast("Nothing to copy");
      return;
    }
    copyText(String(v)).then(
      () => toast("Copied"),
      () => toast("Copy failed"),
    );
  }
  $("btnCopy").addEventListener("click", copyResult);

  document.addEventListener("paste", (e) => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || anyDrawerOpen())
      return;
    const text = (e.clipboardData || window.clipboardData).getData("text");
    const s = text
      .replace(/[\s,]/g, "")
      .replace(/\*/g, "×")
      .replace(/\//g, "÷")
      .replace(/-/g, "−");
    try {
      if (!s || !tokenize(s).length) throw new CalcError();
    } catch {
      toast("Can't paste that");
      return;
    }
    e.preventDefault();
    S.expr = s.slice(0, 150);
    S.justEvaluated = false;
    S.error = null;
    render();
  });

  /* ================= Keyboard ================= */
  function press(act, val) {
    const sel =
      val !== undefined
        ? `.k[data-act="${act}"][data-val="${val}"]`
        : `.k[data-act="${act}"]`;
    const btn = document.querySelector(sel);
    if (btn) {
      btn.classList.add("pressed");
      setTimeout(() => btn.classList.remove("pressed"), 110);
    }
    handle(act, val);
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (anyDrawerOpen()) closeAllDrawers();
      else if (!/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) press("ac");
      return;
    }
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || anyDrawerOpen())
      return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === "c" && !String(window.getSelection())) {
        e.preventDefault();
        copyResult();
      }
      return;
    }
    if (e.altKey) return;

    const k = e.key;
    let handled = true;
    if (/^[0-9]$/.test(k)) press("num", k);
    else if (k === "." || k === ",") press("dot");
    else if (k === "+") press("op", "+");
    else if (k === "-") press("op", "−");
    else if (k === "*" || k === "x" || k === "X") press("op", "×");
    else if (k === "/") press("op", "÷");
    else if (k === "^") press("pow", "^");
    else if (k === "(" || k === ")") press("paren", k);
    else if (k === "%") press("pct");
    else if (k === "!") press("fact");
    else if (k === "Enter" || k === "=") press("eq");
    else if (k === "Backspace") press("back");
    else if (k === "Delete") press("ac");
    else if (k === "p" || k === "P") handle("const", "π");
    else if (k === "h" || k === "H") {
      renderHistory();
      openDrawer(historyDrawer);
    } else handled = false;
    if (handled) e.preventDefault();
  });

  /* ================= Settings ================= */
  function applyTheme() {
    document.documentElement.dataset.theme = S.settings.theme;
  }
  document.querySelectorAll('input[name="theme"]').forEach((r) => {
    r.checked = r.value === S.settings.theme;
    r.addEventListener("change", () => {
      S.settings.theme = r.value;
      applyTheme();
      save();
    });
  });
  $("localeSelect").value = S.settings.locale;
  $("localeSelect").addEventListener("change", (e) => {
    S.settings.locale = e.target.value;
    save();
    render();
    renderHistory();
    if (toolsReady) calcTool();
  });
  $("hapticsToggle").checked = S.settings.haptics;
  $("hapticsToggle").addEventListener("change", (e) => {
    S.settings.haptics = e.target.checked;
    save();
  });
  $("btnReset").addEventListener("click", () => {
    S.history = [];
    S.memory = 0;
    S.ans = 0;
    save();
    renderHistory();
    render();
    toast("History and memory cleared");
  });

  /* ================= Tools ================= */
  const num = (id, label, o = {}) => ({ id, label, type: "number", ...o });
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const parseDate = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  };
  const fmtT = (n, d = 2) =>
    new Intl.NumberFormat(S.settings.locale, {
      minimumFractionDigits: d === 2 ? 2 : 0,
      maximumFractionDigits: d,
    }).format(n);

  const UNITS = {
    Length: {
      m: 1,
      km: 1000,
      cm: 0.01,
      mm: 0.001,
      in: 0.0254,
      ft: 0.3048,
      yd: 0.9144,
      mi: 1609.344,
    },
    Weight: {
      kg: 1,
      g: 0.001,
      mg: 1e-6,
      t: 1000,
      lb: 0.45359237,
      oz: 0.028349523125,
    },
    Speed: { "km/h": 1 / 3.6, "m/s": 1, mph: 0.44704, kn: 0.514444444 },
    Area: {
      "m²": 1,
      "km²": 1e6,
      ha: 1e4,
      acre: 4046.8564224,
      "ft²": 0.09290304,
    },
    Volume: {
      L: 1,
      mL: 0.001,
      "m³": 1000,
      "gal (US)": 3.785411784,
      cup: 0.2365882365,
    },
    Temperature: { "°C": 1, "°F": 1, K: 1 },
  };
  const toC = (v, u) =>
    u === "°F" ? ((v - 32) * 5) / 9 : u === "K" ? v - 273.15 : v;
  const fromC = (c, u) =>
    u === "°F" ? (c * 9) / 5 + 32 : u === "K" ? c + 273.15 : c;

  const TOOLS = [
    {
      id: "percent",
      name: "Percentage",
      fields: [num("value", "Value"), num("pct", "Percent (%)")],
      calc: ({ value, pct }) => [
        {
          label: `${fmtT(pct, 4)}% of ${fmtT(value, 4)}`,
          raw: (value * pct) / 100,
          d: 4,
        },
        { label: "Value + percent", raw: value * (1 + pct / 100), d: 4 },
        { label: "Value − percent", raw: value * (1 - pct / 100), d: 4 },
      ],
    },
    {
      id: "change",
      name: "Percent change",
      fields: [num("from", "From"), num("to", "To")],
      calc: ({ from, to }) =>
        from === 0
          ? "“From” cannot be zero."
          : [
              {
                label: "Change",
                raw: ((to - from) / from) * 100,
                d: 2,
                text: fmtT(((to - from) / from) * 100, 2) + "%",
              },
              { label: "Difference", raw: to - from, d: 4 },
            ],
    },
    {
      id: "discount",
      name: "Discount & GST",
      defaults: { gst: "18" },
      fields: [
        num("price", "Price"),
        num("disc", "Discount (%)", { optional: true }),
        num("gst", "GST (%)", { optional: true }),
      ],
      calc: ({ price, disc, gst }) => {
        const d = (price * disc) / 100;
        const after = price - d;
        const g = (after * gst) / 100;
        return [
          { label: "Discount amount", raw: d },
          { label: "Price after discount", raw: after },
          { label: "GST amount", raw: g },
          { label: "Final price", raw: after + g },
        ];
      },
    },
    {
      id: "emi",
      name: "Loan EMI",
      fields: [
        num("p", "Loan amount"),
        num("rate", "Interest rate (% / year)"),
        num("years", "Tenure (years)"),
      ],
      calc: ({ p, rate, years }) => {
        const n = years * 12;
        if (n <= 0) return "Tenure must be greater than zero.";
        const r = rate / 12 / 100;
        const emi =
          r === 0
            ? p / n
            : (p * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
        return [
          { label: "Monthly EMI", raw: emi },
          { label: "Total interest", raw: emi * n - p },
          { label: "Total payment", raw: emi * n },
        ];
      },
    },
    {
      id: "tip",
      name: "Tip & split bill",
      defaults: { tip: "10", people: "1" },
      fields: [
        num("bill", "Bill amount"),
        num("tip", "Tip (%)", { optional: true }),
        num("people", "People"),
      ],
      calc: ({ bill, tip, people }) => {
        if (people < 1) return "People must be at least 1.";
        const t = (bill * tip) / 100;
        return [
          { label: "Tip", raw: t },
          { label: "Total", raw: bill + t },
          { label: "Per person", raw: (bill + t) / people },
        ];
      },
    },
    {
      id: "bmi",
      name: "BMI",
      fields: [num("w", "Weight (kg)"), num("h", "Height (cm)")],
      calc: ({ w, h }) => {
        if (h <= 0 || w <= 0) return "Enter positive values.";
        const b = w / Math.pow(h / 100, 2);
        const cat =
          b < 18.5
            ? "Underweight"
            : b < 25
              ? "Normal"
              : b < 30
                ? "Overweight"
                : "Obese";
        return [
          { label: "BMI", raw: b, d: 1 },
          { label: "Category", text: cat },
        ];
      },
    },
    {
      id: "unit",
      name: "Unit converter",
      defaults: { cat: "Length", from: "km", to: "mi" },
      fields: (v) => [
        {
          id: "cat",
          label: "Type",
          type: "select",
          options: Object.keys(UNITS),
          rebuild: true,
        },
        num("value", "Value"),
        {
          id: "from",
          label: "From",
          type: "select",
          options: Object.keys(UNITS[v.cat]),
        },
        {
          id: "to",
          label: "To",
          type: "select",
          options: Object.keys(UNITS[v.cat]),
        },
      ],
      onRebuild: (v) => {
        const u = Object.keys(UNITS[v.cat]);
        v.from = u[0];
        v.to = u[1] || u[0];
      },
      calc: ({ cat, value, from, to }) => {
        let out;
        if (cat === "Temperature") out = fromC(toC(value, from), to);
        else out = (value * UNITS[cat][from]) / UNITS[cat][to];
        return [
          {
            label: `${fmtT(value, 6)} ${from} =`,
            text: `${fmtT(out, 6)} ${to}`,
            raw: out,
            d: 6,
          },
        ];
      },
    },
    {
      id: "age",
      name: "Age calculator",
      defaults: { on: todayStr() },
      fields: [
        { id: "dob", label: "Date of birth", type: "date" },
        { id: "on", label: "Age on", type: "date" },
      ],
      calc: ({ dob, on }) => {
        const d = parseDate(dob),
          t = parseDate(on);
        if (!d || !t) return null;
        if (d > t) return "Date of birth must be before the second date.";
        let y = t.getFullYear() - d.getFullYear();
        let m = t.getMonth() - d.getMonth();
        let dd = t.getDate() - d.getDate();
        if (dd < 0) {
          m--;
          dd += new Date(t.getFullYear(), t.getMonth(), 0).getDate();
        }
        if (m < 0) {
          y--;
          m += 12;
        }
        let nb = new Date(t.getFullYear(), d.getMonth(), d.getDate());
        if (nb < t)
          nb = new Date(t.getFullYear() + 1, d.getMonth(), d.getDate());
        return [
          { label: "Age", text: `${y}y ${m}m ${dd}d` },
          { label: "Total days", raw: Math.round((t - d) / 864e5), d: 0 },
          {
            label: "Next birthday in",
            text: `${Math.round((nb - t) / 864e5)} days`,
          },
        ];
      },
    },
  ];

  const toolValues = {};
  let toolIndex = 0;
  const HINT = "Enter the values above to see results.";

  function initTools() {
    TOOLS.forEach((t, i) => {
      const o = document.createElement("option");
      o.value = i;
      o.textContent = t.name;
      toolSelect.append(o);
    });
    toolSelect.addEventListener("change", () => {
      toolIndex = Number(toolSelect.value);
      renderTool();
    });
    renderTool();
  }

  function renderTool() {
    const tool = TOOLS[toolIndex];
    const vals = (toolValues[tool.id] ||= { ...(tool.defaults || {}) });
    const fields =
      typeof tool.fields === "function" ? tool.fields(vals) : tool.fields;
    toolForm.replaceChildren();
    fields.forEach((f) => {
      const label = document.createElement("label");
      label.className = "fld";
      const span = document.createElement("span");
      span.textContent = f.label;
      let input;
      if (f.type === "select") {
        input = document.createElement("select");
        f.options.forEach((opt) => {
          const o = document.createElement("option");
          o.value = o.textContent = opt;
          input.append(o);
        });
        if (vals[f.id] === undefined || !f.options.includes(vals[f.id]))
          vals[f.id] = f.options[0];
        input.value = vals[f.id];
      } else {
        input = document.createElement("input");
        input.type = f.type;
        if (f.type === "number") {
          input.inputMode = "decimal";
          input.step = "any";
        }
        input.value = vals[f.id] ?? "";
      }
      input.addEventListener("input", () => {
        vals[f.id] = input.value;
        if (f.rebuild) {
          if (tool.onRebuild) tool.onRebuild(vals);
          renderTool();
        } else calcTool();
      });
      label.append(span, input);
      toolForm.append(label);
    });
    calcTool();
  }

  function calcTool() {
    const tool = TOOLS[toolIndex];
    const vals = toolValues[tool.id];
    const fields =
      typeof tool.fields === "function" ? tool.fields(vals) : tool.fields;
    const nums = {};
    let missing = false;
    fields.forEach((f) => {
      const v = vals[f.id];
      if (f.type === "select" || f.type === "date") nums[f.id] = v;
      else {
        const n = parseFloat(v);
        if (Number.isNaN(n)) {
          if (f.optional) nums[f.id] = 0;
          else missing = true;
        } else nums[f.id] = n;
      }
    });
    toolResults.replaceChildren();
    const out = missing ? null : tool.calc(nums);
    if (!Array.isArray(out)) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = typeof out === "string" ? out : HINT;
      toolResults.append(p);
      return;
    }
    out.forEach((r) => {
      if (r.raw != null && !Number.isFinite(r.raw)) return;
      const row = document.createElement("div");
      row.className = "res";
      const span = document.createElement("span");
      span.textContent = r.label;
      const strong = document.createElement("strong");
      strong.textContent = r.text ?? fmtT(r.raw, r.d ?? 2);
      row.append(span, strong);
      if (r.raw != null) {
        const b = document.createElement("button");
        b.className = "use";
        b.textContent = "Use";
        b.title = "Send to calculator";
        b.addEventListener("click", () => {
          setMode("standard");
          S.expr = rawNum(Number(r.raw.toFixed(r.d ?? 2)));
          S.justEvaluated = false;
          S.error = null;
          render();
          toast("Sent to calculator");
        });
        row.append(b);
      }
      toolResults.append(row);
    });
  }

  /* ================= Boot ================= */
  applyTheme();
  applySecond();
  renderHistory();
  render();
})();
