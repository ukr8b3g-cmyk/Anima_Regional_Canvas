// Runs the entire production extension with controlled DOM/canvas/Image doubles.
// This checks state and serialization, not browser rendering or ComfyUI E2E.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";

const root = process.env.ARC_SOURCE_ROOT || fileURLToPath(new URL("../", import.meta.url));
const source = readFileSync(path.join(root, "web/anima_regional_canvas.js"), "utf8");
// One-pixel PNGs keep the encoder double distinct from a failed canvas export.
const png = color => "data:image/png;base64," + ({
  red: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  blue: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC",
  white: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
})[color];
const payload = (color = "red", width = 64, height = 64) => JSON.stringify({
  version: 2, width, height, data_url: png(color),
});

function fixture(initial = "", nodeName = "AnimaRegionalInpaintCanvas") {
  const elements = [], images = [], timers = new Map(), intervals = new Map(), backups = new Map();
  const warnings = [];
  let sequence = 0, extension;
  class Element {
    constructor(tag) {
      this.tagName = tag;
      this.style = { setProperty(name, value) { this[name] = value; } };
      this.dataset = {};
      this.children = [];
      this.listeners = new Map();
      this.classList = { add() {}, remove() {}, toggle() {} };
      this.clientWidth = this.clientHeight = 256;
      this.isConnected = true;
      this.width = 300;
      this.height = 150;
      this.value = "";
      elements.push(this);
    }
    appendChild(child) { this.children.push(child); return child; }
    setAttribute(name, value) { this[name] = value; }
    append(...children) { this.children.push(...children); }
    addEventListener(type, callback) {
      const callbacks = this.listeners.get(type) || [];
      callbacks.push(callback);
      this.listeners.set(type, callbacks);
    }
    removeEventListener(type, callback) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter(fn => fn !== callback));
    }
    fire(type, overrides = {}) {
      const event = { preventDefault() {}, stopPropagation() {}, button: 0,
        clientX: 16, clientY: 16, pointerId: 1, ...overrides };
      for (const callback of this.listeners.get(type) || []) callback(event);
    }
    click() { this.fire("click"); }
    remove() { this.isConnected = false; }
    querySelectorAll() { return []; }
    setPointerCapture() {}
    getBoundingClientRect() { return { left: 0, top: 0, width: 256, height: 256 }; }
  }
  class Canvas extends Element {
    constructor() {
      super("canvas");
      this.color = "white";
      const canvas = this;
      this.context = {
        fillStyle: "#ffffff",
        fillRect() { canvas.color = this.fillStyle === "#ffffff" ? "white" : "red"; },
        clearRect() { canvas.color = "white"; },
        drawImage(image) { canvas.color = image.color; },
        getImageData() { return { color: canvas.color, data: canvas.color === "white"
          ? [255, 255, 255, 255] : [255, 0, 0, 255] }; },
        putImageData(image) { canvas.color = image.color; },
        save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
        stroke() { canvas.color = this.strokeStyle === "#ffffff" ? "white" : "red"; },
        fill() { canvas.color = this.fillStyle === "#ffffff" ? "white" : "red"; },
      };
    }
    get width() { return this._width; }
    set width(value) { this._width = value; this.color = "white"; }
    get height() { return this._height; }
    set height(value) { this._height = value; this.color = "white"; }
    getContext() { return this.context; }
    toDataURL() { return png(this.color); }
  }
  class ControlledImage {
    constructor() { images.push(this); }
    complete(color = "red", width = 64, height = 64) {
      this.color = color;
      this.naturalWidth = width;
      this.naturalHeight = height;
      this.onload?.();
    }
    fail() { this.onerror?.(); }
  }
  const document = new Element("document");
  document.visibilityState = "visible";
  document.createElement = tag => tag === "canvas" ? new Canvas() : new Element(tag);
  document.getElementById = id => elements.find(element => element.id === id);
  document.head = new Element("head");
  document.body = new Element("body");
  const app = { graph: { setDirtyCanvas() {} }, registerExtension(value) { extension = value; } };
  app.api = { apiURL: path => `/base/api${path}` };
  const window = new Element("window");
  window.comfyAPI = { app: { app } };
  const context = vm.createContext({
    window, document, Image: ControlledImage, URLSearchParams, atob,
    URL: { createObjectURL: () => `blob:${++sequence}`, revokeObjectURL() {} },
    localStorage: { getItem: key => backups.get(key), setItem: (key, value) => backups.set(key, value),
      removeItem: key => backups.delete(key) },
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout(fn, delay) { const id = ++sequence; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn) { const id = ++sequence; intervals.set(id, fn); return id; },
    clearInterval(id) { intervals.delete(id); },
    requestAnimationFrame(fn) { fn(); },
    console: { warn(...args) { warnings.push(args); } },
  });
  vm.runInContext(source, context);
  class Node {
    constructor() {
      this.id = 1;
      this.type = nodeName;
      this.properties = {};
      this.size = [1430, 1270];
      this.inputs = nodeName === "AnimaRegionalInpaintCanvas" ? [{ name: "image", link: null }] : [];
      this.widgets = [
        ["width", 64], ["height", 64], ["batch_size", 1], ["brush_size", 8], ["region_strength", 1],
        ["regional_enabled", true], ["canvas_data", initial],
        ...["quality", "scene", "red", "blue", "yellow", "green", "magenta", "negative"].map(key => [`${key}_prompt`, ""]),
      ].map(([name, value]) => ({ name, value }));
      this.source = { widgets: [{ name: "image", value: "A.png" }] };
      this.graph = { links: { 10: { origin_id: 2 } }, getNodeById: () => this.source };
    }
    addDOMWidget() {}
    addInput(name, type) { this.inputs.push({ name, type, link: null }); }
    removeInput(index) { this.inputs.splice(index, 1); }
    setSize(size) { this.size = size; }
  }
  extension.beforeRegisterNodeDef(Node, { name: nodeName });
  const node = new Node();
  node.onNodeCreated();
  const canvas = elements.find(element => element.className === "arc-canvas");
  const mask = elements.filter(element => element.tagName === "canvas")[1];
  const button = text => elements.find(element => element.textContent === text);
  const widget = name => node.widgets.find(widget => widget.name === name);
  const serialize = () => {
    const workflow = {};
    node.onSerialize(workflow);
    return workflow;
  };
  const saved = () => widget("canvas_data").value;
  const poll = () => {
    for (const [id, timer] of [...timers]) {
      if (timer.delay !== 1500 && timer.delay !== 100) continue;
      timers.delete(id);
      timer.fn();
    }
  };
  const connect = name => {
    node.source.widgets[0].value = name;
    node.inputs[0].link = name ? 10 : null;
    node.onConnectionsChange?.(1, 0);
  };
  const configure = text => {
    widget("canvas_data").value = text;
    node.properties = { arcCanvasData: text, arcCanvasSizeVersion: 1 };
    node.onConfigure({ properties: { ...node.properties } });
  };
  const draw = () => { canvas.fire("pointerdown"); canvas.fire("pointerup"); };
  return { node, canvas, mask, button, widget, images, saved, serialize, poll, connect,
    configure, draw, window, document, intervals, timers, warnings, elements, backups };
}

function loadWorkflow(f, workflow) {
  const values = workflow.widgets_values;
  f.node.widgets.forEach((widget, i) => {
    if (i in values) {
      widget.value = values[i];
      widget.callback?.();
    }
  });
  f.node.properties = { ...workflow.properties };
  f.node.onConfigure(workflow);
}

for (const kind of ["legacy property", "legacy widget", "current widget", "legacy backup"]) {
  test(`${kind} preserves 300x150 paint through decode, save and reload`, () => {
    const f = fixture();
    const original = payload("blue", 300, 150);
    const properties = {};
    const values = [300, 150];
    const index = f.node.widgets.indexOf(f.widget("canvas_data"));
    if (kind === "legacy property") properties.arcCanvasData = original;
    else if (kind === "legacy backup") {
      f.backups.set("anima_regional_canvas:AnimaRegionalInpaintCanvas:1", original);
      values[index] = "";
    } else {
      if (kind === "current widget") properties.arcCanvasSizeVersion = 1;
      values[index] = original;
    }
    loadWorkflow(f, { properties, widgets_values: values });
    const pending = f.serialize();
    assert.equal(pending.widgets_values[index], original);
    assert.deepEqual([...pending.widgets_values.slice(0, 2)], [300, 150]);
    assert.equal(f.images.at(-1).src, JSON.parse(original).data_url);
    f.images.at(-1).complete("blue", 300, 150);
    for (const timer of [...f.timers.values()]) if (timer.delay === 120) timer.fn();
    const saved = f.serialize();
    assert.equal(saved.properties.arcCanvasData, undefined);
    assert.equal(saved.properties.arcCanvasSizeVersion, 1);
    assert.equal(saved.widgets_values[index], original);
    const again = fixture();
    loadWorkflow(again, JSON.parse(JSON.stringify(saved)));
    again.images.at(-1).complete("blue", 300, 150);
    assert.deepEqual([again.mask.width, again.mask.height, again.mask.color], [300, 150, "blue"]);
    assert.equal(again.serialize().widgets_values[index], original);
  });
}

test("workflows without canvas_data use their own dimensions and can recover a backup", () => {
  const f = fixture();
  loadWorkflow(f, { widgets_values: [768, 512], properties: {} });
  assert.deepEqual([f.mask.width, f.mask.height], [768, 512]);
  const original = payload("blue", 300, 150);
  f.backups.set("anima_regional_canvas:AnimaRegionalInpaintCanvas:1", original);
  loadWorkflow(f, { widgets_values: [300, 150], properties: {} });
  assert.equal(f.saved(), original);
  f.images.at(-1).complete("blue", 300, 150);
  assert.equal(f.mask.color, "blue");
});

test("a current cleared canvas stays empty even with a stale legacy property", () => {
  const f = fixture();
  const values = [300, 150];
  for (const cleared of ["", JSON.stringify({ version: 2, width: 300, height: 150, data_url: "" })]) {
    values[f.node.widgets.indexOf(f.widget("canvas_data"))] = cleared;
    loadWorkflow(f, { widgets_values: values, properties: {
      arcCanvasSizeVersion: 1, arcCanvasData: payload("blue", 300, 150),
    } });
    assert.equal(f.images.length, 0);
    assert.equal(JSON.parse(f.saved()).data_url, "");
    assert.deepEqual([f.mask.width, f.mask.height], [300, 150]);
  }
});

test("only the empty legacy default migrates to 1024, including a white PNG", () => {
  for (const [version, data, width, height] of [
    [0, "", 1024, 1024], [0, payload("white", 300, 150), 1024, 1024],
    [1, "", 300, 150], [1, payload("white", 300, 150), 300, 150],
  ]) {
    const f = fixture("", "AnimaRegionalCanvas");
    const values = [300, 150];
    values[f.node.widgets.indexOf(f.widget("canvas_data"))] = data ||
      JSON.stringify({ version: 2, width: 300, height: 150, data_url: "" });
    loadWorkflow(f, { properties: { arcCanvasSizeVersion: version }, widgets_values: values });
    if (data) f.images.at(-1)?.complete("white", 300, 150);
    const workflow = f.serialize();
    assert.deepEqual([f.mask.width, f.mask.height, f.mask.color], [width, height, "white"]);
    assert.equal(JSON.parse(f.saved()).data_url, "");
    const again = fixture();
    loadWorkflow(again, workflow);
    assert.deepEqual([again.mask.width, again.mask.height], [width, height]);
  }
});

test("legacy default widgets never override a different saved mask size or a failed decode", () => {
  const f = fixture();
  const original = payload("red", 512, 256);
  const values = [300, 150];
  values[f.node.widgets.indexOf(f.widget("canvas_data"))] = JSON.stringify({ width: 300, height: 150, data_url: "" });
  loadWorkflow(f, { properties: { arcCanvasData: original }, widgets_values: values });
  f.images.at(-1).fail();
  f.window.fire("blur");
  assert.equal(f.saved(), original);
  assert.deepEqual([...f.serialize().widgets_values.slice(0, 2)], [512, 256]);
});

test("input previews use the host API base and preserve subfolders", () => {
  const f = fixture();
  f.connect("folder A/赤 & 青.png");
  f.poll();
  const url = new URL(f.images.at(-1).src, "https://example.test");
  assert.equal(url.pathname, "/base/api/view");
  assert.equal(url.searchParams.get("filename"), "赤 & 青.png");
  assert.equal(url.searchParams.get("subfolder"), "folder A");
  assert.equal(url.searchParams.get("type"), "input");
});

test("Clear followed by immediate drawing survives late forced image completion", () => {
  const f = fixture();
  f.connect("A.png");
  f.poll();
  f.images.at(-1).complete("A");
  f.button("Clear").click();
  const pending = f.images.at(-1);
  f.draw();
  const expected = f.saved();
  pending.complete("A", 128, 128);
  assert.equal(f.mask.color, "red");
  assert.equal(f.saved(), expected);
  assert.equal(f.widget("width").value, 64);
});

test("B then A completion keeps the connected B image and dimensions", () => {
  const f = fixture();
  f.connect("A.png"); f.poll();
  const a = f.images.at(-1);
  f.connect("B.png"); f.poll();
  const b = f.images.at(-1);
  b.complete("B", 128, 64);
  const expected = f.saved();
  a.complete("A", 64, 128);
  assert.equal(f.canvas.color, "B");
  assert.equal(f.widget("width").value, 128);
  assert.equal(f.saved(), expected);
});

test("unchanged in-flight image is not requested repeatedly", () => {
  const f = fixture();
  f.connect("A.png"); f.poll(); f.poll(); f.poll();
  assert.equal(f.images.length, 1);
});

test("filename change is checked again at completion without a connection event", () => {
  const f = fixture();
  f.connect("A.png"); f.poll();
  const a = f.images.at(-1);
  const expected = f.saved();
  f.node.source.widgets[0].value = "B.png";
  a.complete("A", 256, 256);
  assert.equal(f.saved(), expected);
  f.poll();
  f.images.at(-1).complete("B", 128, 64);
  assert.equal(f.canvas.color, "B");
});

test("failed connected image can be retried by the next poll", () => {
  const f = fixture();
  f.connect("A.png"); f.poll();
  f.images.at(-1).fail();
  f.poll();
  assert.equal(f.images.length, 2);
  f.images.at(-1).complete("A");
  assert.equal(f.canvas.color, "A");
});

test("manual resize supersedes an in-flight image", () => {
  const f = fixture();
  f.connect("A.png"); f.poll();
  const old = f.images.at(-1);
  const width = f.elements.find(element => element.title === "Canvas width. Apply on change or Enter.");
  width.value = "128";
  width.fire("change");
  const expected = f.saved();
  old.complete("A", 256, 256);
  assert.equal(f.saved(), expected);
  assert.equal(f.canvas.width, 128);
});

for (const action of ["disconnect", "remove", "configure"]) {
  test(`late connected image cannot mutate after ${action}`, () => {
    const f = fixture();
    f.connect("A.png"); f.poll();
    const old = f.images.at(-1);
    if (action === "disconnect") f.connect(null);
    if (action === "remove") f.node.onRemoved();
    if (action === "configure") f.configure(payload("blue", 128, 64));
    const expected = f.saved();
    old.complete("A", 256, 256);
    assert.equal(f.saved(), expected);
    assert.notEqual(f.widget("width").value, 256);
    if (action === "remove") assert.equal(f.intervals.size, 0);
  });
}

for (const type of ["AnimaRegionalCanvas", "AnimaRegionalInpaintCanvas"]) {
  test(`${type} restores its last saved pixels when the browser resets the drawing context`, () => {
    const f = fixture("", type);
    f.draw();
    const saved = f.saved(), backup = [...f.backups];
    f.mask.fire("contextlost");
    f.mask.color = "white";
    // A restored surface may be readable before the restoration handler runs.
    f.window.fire("blur");
    assert.equal(f.saved(), saved);
    assert.deepEqual([...f.backups], backup);
    f.mask.fire("contextrestored");
    assert.equal(f.serialize().widgets_values[6], saved);
    f.images.at(-1).complete("red");
    assert.equal(f.mask.color, "red");
    assert.equal(f.saved(), saved);
    assert.deepEqual([...f.backups], backup);
    assert.ok(f.elements.find(el => el.className === "arc-save-warning").hidden);
    f.button("Clear").click();
    assert.equal(JSON.parse(f.saved()).data_url, "");
  });

  for (const fault of ["read", "lost context", "empty URL", "invalid PNG", "truncated PNG", "encode"]) {
    test(`${type} keeps its last workflow and backup after ${fault} and retries the next save`, () => {
      const f = fixture("", type);
      f.draw();
      const saved = f.saved(), backup = [...f.backups], index = f.node.widgets.indexOf(f.widget("canvas_data"));
      assert.equal(JSON.parse(saved).data_url, png("red"));
      const read = f.mask.context.getImageData, encode = f.mask.toDataURL;
      if (fault === "read") f.mask.context.getImageData = () => { throw Error("read failed"); };
      if (fault === "lost context") {
        f.mask.context.isContextLost = () => true;
        f.mask.context.getImageData = () => ({ data: [255,255,255,255] });
      }
      if (fault === "empty URL") f.mask.toDataURL = () => "data:,";
      if (fault === "invalid PNG") f.mask.toDataURL = () => "data:image/png;base64,YmFk";
      if (fault === "truncated PNG") f.mask.toDataURL = () => png("blue").slice(0, -12);
      if (fault === "encode") f.mask.toDataURL = () => { throw Error("encode failed"); };
      f.mask.color = "blue";
      f.window.fire("blur");
      f.document.visibilityState = "hidden";
      f.document.fire("visibilitychange");
      assert.equal(f.serialize().widgets_values[index], saved);
      assert.equal(f.saved(), saved);
      assert.deepEqual([...f.backups], backup);
      assert.equal(f.warnings.length, 1);
      const warning = f.elements.find(el => el.className === "arc-save-warning");
      assert.equal(warning.hidden, false);
      f.mask.context.getImageData = read;
      f.mask.context.isContextLost = () => false;
      f.mask.toDataURL = encode;
      assert.equal(JSON.parse(f.serialize().widgets_values[index]).data_url, png("blue"));
      assert.equal(warning.hidden, true);
      assert.equal([...f.backups.values()][0], f.saved());
      f.button("Clear").click();
      assert.equal(JSON.parse(f.saved()).data_url, "");
      assert.equal(f.backups.size, 0);
    });
  }
}

test("A failed download encoder reports the error without retrying recursively or losing the mask", () => {
  const f = fixture();
  f.draw();
  const saved = f.saved(), warning = f.elements.find(el => el.className === "arc-save-warning");
  for (const encode of [done => done(null), () => { throw Error("cannot encode"); }]) {
    let calls = 0;
    f.mask.toBlob = done => { calls++; encode(done); };
    f.button("Save Canvas").click();
    assert.equal(calls, 1);
    assert.equal(warning.hidden, false);
    assert.equal(f.saved(), saved);
    assert.equal(f.serialize().widgets_values[6], saved);
    assert.equal(warning.hidden, true);
  }
});

test("Clear during a context loss is not undone by restoration", () => {
  const f = fixture();
  f.draw();
  f.mask.fire("contextlost");
  f.button("Clear").click();
  f.mask.fire("contextrestored");
  assert.equal(f.images.length, 0);
  assert.equal(JSON.parse(f.saved()).data_url, "");
  assert.equal(f.backups.size, 0);
});

test("Failed PNG export keeps workflow dimensions paired with the saved mask until retry", () => {
  const f = fixture();
  f.draw();
  const saved = f.saved(), encode = f.mask.toDataURL;
  f.mask.toDataURL = () => "data:,";
  const width = f.elements.find(el => el.title === "Canvas width. Apply on change or Enter.");
  width.value = "128"; width.fire("change");
  assert.deepEqual([...f.serialize().widgets_values.slice(0, 2)], [64, 64]);
  assert.equal(f.saved(), saved);
  f.mask.toDataURL = encode;
  assert.equal(f.serialize().widgets_values[0], 128);
  assert.equal(JSON.parse(f.saved()).width, 128);
});

test("A failed mask read cannot erase paint while switching the Inpaint source", () => {
  const f = fixture();
  f.draw();
  const saved = f.saved(), read = f.mask.context.getImageData;
  f.mask.context.getImageData = () => { throw Error("unreadable"); };
  f.connect("new.png"); f.images.at(-1).complete("B", 192, 128);
  assert.equal(f.saved(), saved);
  assert.equal(f.mask.color, "red");
  f.mask.context.getImageData = read;
  f.poll(); f.images.at(-1).complete("B", 192, 128);
  assert.deepEqual([f.mask.width, f.mask.height, f.mask.color], [192, 128, "red"]);
});

test("Unreadable legacy pixels do not qualify as an empty 300x150 canvas", () => {
  const f = fixture(), read = f.mask.context.getImageData;
  const original = payload("red", 300, 150);
  loadWorkflow(f, { properties: {arcCanvasData: original}, widgets_values: [300, 150] });
  f.mask.context.getImageData = () => { throw Error("unreadable"); };
  f.images.at(-1).complete("red", 300, 150);
  assert.equal(f.saved(), original);
  assert.deepEqual([f.mask.width, f.mask.height], [300, 150]);
  f.mask.context.getImageData = read;
  assert.equal(f.serialize().widgets_values[f.node.widgets.indexOf(f.widget("canvas_data"))], original);
});

test("restore waiting preserves original workflow and queue widget through save hooks", () => {
  const original = payload("red", 128, 64);
  const f = fixture(original);
  f.window.fire("blur");
  f.document.visibilityState = "hidden";
  f.document.fire("visibilitychange");
  f.poll();
  f.draw(); // No editing of a not-yet-restored white canvas.
  f.button("Save Canvas").click();
  const workflow = f.serialize();
  assert.equal(f.saved(), original);
  assert.equal(workflow.properties.arcCanvasData, undefined);
  assert.equal(f.node.properties.arcCanvasData, undefined);
  assert.equal(workflow.widgets_values[f.node.widgets.indexOf(f.widget("canvas_data"))], original);
  assert.equal(workflow.widgets_values[f.node.widgets.indexOf(f.widget("width"))], 128);
  f.images[0].complete("red", 128, 64);
  assert.equal(f.mask.color, "red");
  f.draw();
  assert.equal(JSON.parse(f.saved()).data_url, png("red"));
});

test("reconfigure supersedes restore; original response cannot replace latest payload", () => {
  const f = fixture(payload("red"));
  const old = f.images[0];
  f.configure(payload("blue", 128, 64));
  const latest = f.images.at(-1);
  old.complete("red");
  assert.equal(f.saved(), payload("blue", 128, 64));
  latest.complete("blue", 128, 64);
  assert.equal(f.mask.color, "blue");
});

test("restore failure preserves payload until explicit Clear and releases loading", () => {
  const original = payload("red");
  const f = fixture(original);
  f.images[0].fail();
  f.window.fire("blur"); f.poll(); f.serialize();
  assert.equal(f.saved(), original);
  assert.equal(f.warnings.length, 1);
  f.button("Clear").click();
  assert.notEqual(f.saved(), original);
  f.draw();
  assert.equal(f.mask.color, "red");
});

for (const type of ["AnimaRegionalCanvas", "AnimaRegionalInpaintCanvas"]) {
  test(`${type} keeps damaged JSON through save, reload and failed file replacement until Clear`, () => {
    const original = payload("red", 512, 384).slice(0, -2);
    const f = fixture("", type);
    const index = f.node.widgets.indexOf(f.widget("canvas_data"));
    const values = [512, 384];
    values[index] = original;
    f.draw();
    const backups = [...f.backups];
    loadWorkflow(f, { properties: { arcCanvasSizeVersion: 1 }, widgets_values: values });
    f.draw(); f.window.fire("blur"); f.poll();
    const saved = f.serialize();
    assert.equal(saved.widgets_values[index], original);
    assert.deepEqual([...saved.widgets_values.slice(0, 2)], [512, 384]);
    assert.deepEqual([...f.backups], backups);
    assert.equal(f.warnings.length, 1);
    assert.equal(f.mask.color, "white");
    const again = fixture("", type);
    loadWorkflow(again, saved);
    const input = again.elements.find(element => element.type === "file");
    input.files = [{type: "image/png"}];
    input.fire("change"); again.images.at(-1).fail();
    assert.equal(again.serialize().widgets_values[index], original);
    again.button("Clear").click();
    assert.deepEqual(JSON.parse(again.saved()), { version: 2, width: 512, height: 384, data_url: "" });
    again.draw();
    assert.equal(again.mask.color, "red");
  });
}

test("malformed startup and legacy payloads are protected, valid replacements still win", () => {
  const original = '{"width":300,"height":150,"data_url":null}';
  const f = fixture(original);
  const index = f.node.widgets.indexOf(f.widget("canvas_data"));
  assert.equal(f.serialize().widgets_values[index], original);
  const values = [300, 150];
  values[index] = "";
  loadWorkflow(f, { properties: { arcCanvasData: original }, widgets_values: values });
  assert.equal(f.serialize().widgets_values[index], original);
  assert.deepEqual([f.mask.width, f.mask.height], [300, 150]);
  const input = f.elements.find(element => element.type === "file");
  input.files = [{type: "image/png"}]; input.fire("change");
  f.images.at(-1).complete("blue", 256, 128);
  assert.equal(f.saved(), payload("blue", 256, 128));
  values[index] = "broken";
  loadWorkflow(f, { properties: { arcCanvasData: payload("red", 300, 150) }, widgets_values: values });
  f.images.at(-1).complete("red", 300, 150);
  assert.equal(f.saved(), payload("red", 300, 150));
});

test("Clear and removal invalidate pending restore callbacks", () => {
  for (const action of ["clear", "remove"]) {
    const f = fixture(payload("red"));
    const old = f.images[0];
    if (action === "clear") f.button("Clear").click();
    else f.node.onRemoved();
    const expected = f.saved();
    old.complete("red", 256, 256);
    assert.equal(f.saved(), expected);
    assert.equal(f.mask.color, "white");
  }
});

test("connection changes during restore do not orphan restoration", () => {
  const f = fixture(payload("red"));
  f.connect("B.png"); f.poll();
  f.images[0].complete("red");
  f.draw();
  assert.equal(f.mask.color, "red");
  assert.equal(f.images.length, 1);
});

test("Undo cancels pending Clear reload and restores previous paint", () => {
  const f = fixture();
  f.connect("A.png"); f.poll(); f.images.at(-1).complete("A");
  f.draw();
  f.button("Clear").click();
  const old = f.images.at(-1);
  f.button("Undo").click();
  const expected = f.saved();
  old.complete("A", 128, 128);
  assert.equal(f.saved(), expected);
  assert.equal(f.mask.color, "red");
});

test("Load Canvas cannot overwrite drawing or a newer file request", () => {
  const f = fixture();
  const input = f.elements.find(element => element.type === "file");
  input.files = [{ type: "image/png" }];
  input.fire("change");
  const first = f.images.at(-1);
  input.fire("change");
  const second = f.images.at(-1);
  second.complete("blue", 128, 64);
  const expected = f.saved();
  first.complete("red");
  assert.equal(f.saved(), expected);
  input.fire("change");
  const third = f.images.at(-1);
  f.draw();
  third.complete("blue", 256, 256);
  assert.equal(f.mask.color, "red");
  assert.equal(f.widget("width").value, 128);
});

test("existing toolbar size edit and serialized dimensions remain functional", () => {
  const f = fixture();
  const width = f.elements.find(element => element.title === "Canvas width. Apply on change or Enter.");
  width.value = "130";
  width.fire("keydown", { key: "Enter" });
  assert.equal(f.canvas.width, 128);
  const workflow = f.serialize();
  assert.equal(workflow.widgets_values[f.node.widgets.indexOf(f.widget("width"))], 128);
  assert.equal(workflow.properties.arcCanvasSizeVersion, 1);
});

test("Standard restoration preserves queue payload without creating image polling", () => {
  const original = payload("blue", 128, 64);
  const f = fixture(original, "AnimaRegionalCanvas");
  f.poll(); f.draw();
  const workflow = f.serialize();
  assert.equal(f.saved(), original);
  assert.equal(workflow.properties.arcCanvasData, undefined);
  assert.equal(f.images.length, 1);
  assert.equal([...f.timers.values()].filter(timer => timer.delay === 1500).length, 0);
  f.images[0].complete("blue", 128, 64);
  f.draw();
  assert.equal(f.mask.color, "red");
});

test("all eight prompt input switches preserve disabled local text and return on disconnect", () => {
  const f = fixture();
  const rows = f.elements.filter(element => element.className === "arc-row");
  assert.equal(rows.length, 8);
  for (const row of rows) {
    const textarea = row.children.find(element => element.tagName === "textarea");
    const inputButton = row.children.find(element => element.tagName === "button");
    textarea.value = `LOCAL_${textarea.name}`;
    textarea.fire("input");
    inputButton.click();
    assert.equal(textarea.disabled, true);
    const slot = f.node.inputs.find(input => input.name === `${textarea.name}_in`);
    slot.link = 20;
    inputButton.click(); // A connected cable must remain connected.
    assert.equal(textarea.disabled, true);
    slot.link = null;
    inputButton.click();
    assert.equal(textarea.disabled, false);
    assert.equal(f.widget(textarea.name).value, `LOCAL_${textarea.name}`);
  }
});

test("painted regions survive automatic connected-image change", () => {
  const f = fixture();
  f.connect("A.png"); f.images.at(-1).complete("A");
  f.draw();
  f.connect("B.png"); f.images.at(-1).complete("B", 128, 64);
  assert.equal(f.mask.color, "red");
  assert.equal(f.canvas.width, 128);
  assert.equal(JSON.parse(f.saved()).data_url, png("red"));
});

for (const [width, height] of [[64, 64], [128, 96]]) {
  test(`Undo across an input switch retains the ${width}x${height} background and undoes paint`, () => {
    const f = fixture();
    f.connect("A.png"); f.images.at(-1).complete("A");
    f.draw();
    f.node.source.widgets[0].value = "B.png"; f.poll();
    f.images.at(-1).complete("B", width, height);
    assert.equal(f.mask.color, "red");
    f.button("Undo").click(); f.poll();
    assert.deepEqual([f.canvas.color, f.mask.color], ["B", "white"]);
    assert.deepEqual([f.widget("width").value, f.widget("height").value], [width, height]);
    const saved = JSON.parse(f.saved());
    assert.deepEqual([saved.width, saved.height, saved.data_url], [width, height, ""]);
    assert.equal(f.images.length, 2);
  });
}

for (const [width, height] of [[64, 64], [128, 96]]) {
  test(`Clear reload at the same path retains the refreshed ${width}x${height} input across Undo`, () => {
    const f = fixture();
    f.connect("current.png"); f.images.at(-1).complete("A");
    f.draw(); f.button("Clear").click();
    f.images.at(-1).complete("B", width, height);
    f.button("Undo").click();
    assert.deepEqual([f.mask.color, f.mask.width, f.mask.height], ["red", width, height]);
    f.button("Undo").click(); f.poll();
    assert.deepEqual([f.canvas.color, f.canvas.width, f.canvas.height], ["B", width, height]);
    assert.deepEqual([...f.serialize().widgets_values.slice(0, 2)], [width, height]);
  });
}

test("reloading the same input on Clear preserves the manual resize Undo steps", () => {
  const f = fixture();
  f.connect("A.png"); f.images.at(-1).complete("A");
  const width = f.elements.find(element => element.title === "Canvas width. Apply on change or Enter.");
  width.value = "128"; width.fire("change");
  f.button("Clear").click(); f.images.at(-1).complete("A");
  f.button("Undo").click();
  assert.deepEqual([f.canvas.width, f.canvas.color], [128, "A"]);
  f.button("Undo").click();
  assert.deepEqual([f.canvas.width, f.canvas.color], [64, "A"]);
});

test("Undo maps earlier paint onto only the latest successfully connected background", () => {
  const f = fixture();
  f.connect("A.png"); f.images.at(-1).complete("A");
  f.draw(); f.button("Clear").click();
  const late = f.images.at(-1);
  f.connect("B.png"); f.images.at(-1).complete("B", 192, 128);
  f.connect("C.png"); f.images.at(-1).complete("C", 128, 96);
  late.complete("A");
  const width = f.elements.find(element => element.title === "Canvas width. Apply on change or Enter.");
  width.value = "256"; width.fire("change");
  f.button("Undo").click();
  assert.deepEqual([f.canvas.width, f.canvas.color], [128, "C"]);
  f.button("Undo").click();
  assert.deepEqual([f.mask.width, f.mask.height, f.mask.color], [128, 96, "red"]);
  f.button("Undo").click();
  assert.deepEqual([f.canvas.width, f.canvas.height, f.canvas.color, f.mask.color], [128, 96, "C", "white"]);
});

test("a failed input load leaves working Undo intact and reconfiguration starts new history", () => {
  const f = fixture();
  f.connect("A.png"); f.images.at(-1).complete("A"); f.draw();
  f.connect("B.png"); f.images.at(-1).fail();
  f.button("Undo").click();
  assert.equal(f.canvas.color, "A");
  f.draw(); f.configure(payload("blue", 192, 128));
  f.images.at(-1).complete("blue", 192, 128);
  f.button("Undo").click();
  assert.deepEqual([f.canvas.color, f.mask.color, f.canvas.width], ["blue", "blue", 192]);
});

test("a full-budget edit evicts older masks and their shared background", () => {
  const f = fixture();
  f.connect("A.png"); f.images.at(-1).complete("A");
  f.draw();
  f.connect("B.png"); f.images.at(-1).complete("B", 4096, 4096);
  f.draw();
  f.button("Undo").click(); f.button("Undo").click();
  assert.deepEqual([f.canvas.width, f.mask.height, f.mask.color], [4096, 4096, "red"]);
});

test("Undo restores dimensions as well as paint after toolbar resize", () => {
  const f = fixture();
  f.draw();
  const width = f.elements.find(element => element.title === "Canvas width. Apply on change or Enter.");
  width.value = "128";
  width.fire("change");
  f.button("Undo").click();
  assert.equal(f.canvas.width, 64);
  assert.equal(f.mask.color, "red");
});
