// All positions are in metres. Table surface is y=0. Each player faces local +Z.
import * as T from "three";
export function createTavern(host) {
  "use strict";
  const TAU = 2 * Math.PI,
    PI = Math.PI,
    sin = Math.sin,
    cos = Math.cos,
    vec = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
  const clamp = (x) => Math.max(0, Math.min(x, 1)),
    smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x)),
    step = (x, a, b) => smooth((x - a) / (b - a));
  const lerp = (a, b, x) => a + (b - a) * x;
  const gfx = new T.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: "default",
  });
  const canvas = gfx.domElement;
  canvas.id = "world";
  host.prepend(canvas);
  const world = new T.Scene(),
    cam = new T.PerspectiveCamera(40, 1, 0.025, 26);
  world.background = new T.Color(0x170e16);
  world.fog = new T.FogExp2(0x231319, 0.087);
  function put(o, parent, x = 0, y = 0, z = 0) {
    parent.add(o);
    o.position.set(x, y, z);
    return o;
  }
  const group = (p, ...xyz) => put(new T.Group(), p, ...xyz);
  const materials = new Map(),
    shapes = new Map();
  function material(c) {
    if (c.isMaterial) return c;
    if (!materials.has(c)) {
      const mat = new T.MeshPhongMaterial({
        color: c,
        shininess: 16,
        specular: 0x15100b,
      });
      mat.userData.tintable = true;
      materials.set(c, mat);
    }
    return materials.get(c);
  }
  function geometry(key, fn) {
    if (!shapes.has(key)) shapes.set(key, fn());
    return shapes.get(key);
  }
  function mesh(p, g, c, x, y, z) {
    return put(new T.Mesh(g, material(c)), p, x, y, z);
  }
  function box(p, c, x, y, z, w, h, d) {
    const o = mesh(
      p,
      geometry("cube", () => new T.BoxGeometry()),
      c,
      x,
      y,
      z,
    );
    o.scale.set(w, h, d);
    return o;
  }
  function oval(p, c, x, y, z, w, h = w, d = w, n = 12) {
    if (n === 12)
      n = Math.max(w, h, d) > 0.19 ? 30 : Math.max(w, h, d) > 0.08 ? 22 : 16;
    else if (n <= 10) n = 16;
    const o = mesh(
      p,
      geometry("o" + n, () => sphereSegments(n)),
      c,
      x,
      y,
      z,
    );
    o.scale.set(w, h, d);
    return o;
  }
  function tube(p, c, x, y, z, r, h, b = r, n = 16) {
    return mesh(
      p,
      geometry("c" + [r, b, h, n], () => new T.CylinderGeometry(r, b, h, n)),
      c,
      x,
      y,
      z,
    );
  }
  function hoop(p, c, x, y, z, r, t) {
    return mesh(
      p,
      geometry(
        "r" + [r, t],
        () => new T.TorusGeometry(r, t, r > 1 ? 8 : 10, r > 1 ? 96 : 48),
      ),
      c,
      x,
      y,
      z,
    );
  }
  const ivory = 0xffdfaf,
    ink = 0x211721,
    dark = 0x302028,
    oak = 0x67351f,
    brass = 0xd59a42;
  const steel = new T.MeshPhongMaterial({
    color: 0x424857,
    specular: 0xe1ddd6,
    shininess: 46,
  });
  const gold = new T.MeshPhongMaterial({
    color: 0xe2a03f,
    specular: 0xffe997,
    shininess: 35,
  });
  const plain = (c) => new T.MeshBasicMaterial({ color: c }),
    shine = plain(0xffefb7),
    pin = plain(0xfffbef);
  const paint = (w, h, draw) => {
    const q = document.createElement("canvas");
    q.width = w;
    q.height = h;
    draw(q.getContext("2d"), w, h);
    const map = new T.CanvasTexture(q);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = Math.min(gfx.capabilities.getMaxAnisotropy(), 4);
    return map;
  };
  const mapped = (map) =>
    new T.MeshPhongMaterial({ map, shininess: 8, specular: 0x0d0c0b });
  // Merge rigid subassemblies so changing a joint never requires rebuilding its mesh.
  // Distant avatars share the high-resolution vertex buffers. Only their index
  // lists change. No extra material passes or per-frame geometry rebuilds.
  const distant = new WeakMap();
  function farMesh(g, indices) {
    const far = new T.BufferGeometry();
    for (const [key, attr] of Object.entries(g.attributes))
      far.setAttribute(key, attr);
    far.setIndex(indices);
    distant.set(g, far);
  }
  function sphereSegments(n) {
    const rows = Math.floor(n / 3) * 2;
    const g = new T.SphereGeometry(1, n, rows),
      indices = [];
    for (let j = 0; j < rows; j += 2)
      for (let i = 0; i < n; i += 2) {
        const a = j * (n + 1) + i,
          b = a + 2,
          c = a + 2 * (n + 1),
          d = c + 2;
        if (j > 0) indices.push(b, a, d);
        if (j + 2 < rows) indices.push(a, c, d);
      }
    farMesh(g, indices);
    return g;
  }
  const vertexMat = new T.MeshPhongMaterial({
    vertexColors: true,
    shininess: 15,
    specular: 0x141214,
  });
  function batch(p) {
    const buckets = new Map();
    for (const o of [...p.children]) {
      if (!o.isMesh || o.material.transparent || o.userData.joint) continue;
      const mat = o.material.userData.tintable ? vertexMat : o.material;
      if (!buckets.has(mat)) buckets.set(mat, []);
      buckets.get(mat).push(o);
    }
    for (const [mat, list] of buckets) {
      if (list.length < 2) continue;
      // Keep vertex sharing and the original surface normals across the merged meshes.
      let vertices = 0,
        indices = 0;
      for (const m of list) {
        vertices += m.geometry.attributes.position.count;
        indices +=
          m.geometry.index?.count ?? m.geometry.attributes.position.count;
      }
      const b = new T.BufferGeometry(),
        idx =
          vertices > 65535
            ? new Uint32Array(indices)
            : new Uint16Array(indices);
      const attrs =
        mat === vertexMat
          ? ["position", "normal", "color"]
          : ["position", "normal", "uv"];
      for (const key of attrs) {
        const size = key === "uv" ? 2 : 3;
        b.setAttribute(
          key,
          new T.BufferAttribute(new Float32Array(vertices * size), size),
        );
      }
      const farIndices = [];
      let base = 0,
        offset = 0;
      for (const o of list) {
        o.updateMatrix();
        const g = o.geometry.clone().applyMatrix4(o.matrix);
        const count = g.attributes.position.count;
        for (const key of attrs) {
          const a = b.attributes[key];
          if (key === "color")
            for (let i = 0; i < count; i++)
              o.material.color.toArray(a.array, (base + i) * 3);
          else a.array.set(g.attributes[key].array, base * a.itemSize);
        }
        const countIdx = g.index?.count ?? count;
        for (let k = 0; k < countIdx; k++)
          idx[offset++] = base + (g.index ? g.index.array[k] : k);
        const far = distant.get(o.geometry);
        if (far) {
          for (const index of far.index.array) farIndices.push(base + index);
        } else
          for (let k = offset - countIdx; k < offset; k++)
            farIndices.push(idx[k]);
        base += count;
        p.remove(o);
        g.dispose();
      }
      b.setIndex(new T.BufferAttribute(idx, 1));
      if (farIndices.length < idx.length) farMesh(b, farIndices);
      mesh(p, b, mat, 0, 0, 0);
    }
    return p;
  }
  const soft = paint(128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 1, 64, 64, 63);
    g.addColorStop(0, "white");
    g.addColorStop(0.35, "#ffffff70");
    g.addColorStop(1, "#fff0");
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
  });
  const shadeMat = new T.MeshBasicMaterial({
    map: soft,
    color: 0x130804,
    transparent: true,
    opacity: 0.83,
    depthWrite: false,
  });
  function shade(p, x, y, z, w, d) {
    const q = mesh(
      p,
      geometry("flat", () => new T.PlaneGeometry()),
      shadeMat,
      x,
      y,
      z,
    );
    q.scale.set(w, d, 1);
    q.rotation.x = -PI / 2;
    return q;
  }
  const glowMat = new T.SpriteMaterial({
    map: soft,
    color: 0xff8b25,
    blending: T.AdditiveBlending,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
  });
  function glow(p, x, y, z, w) {
    const s = put(new T.Sprite(glowMat), p, x, y, z);
    s.scale.setScalar(w);
    return s;
  }
  const wood = mapped(
    paint(512, 512, (c) => {
      for (let y = 0; y < 512; y += 64) {
        c.fillStyle = ["#6f3a25", "#84472b", "#783f26"][(y / 64) % 3];
        c.fillRect(0, y, 512, 64);
        for (let i = 0; i < 72; i++) {
          c.strokeStyle = Math.random() > 0.47 ? "#ffaf6a18" : "#1b0a0933";
          c.lineWidth = 0.5 + Math.random();
          let v = y + Math.random() * 64;
          c.beginPath();
          c.moveTo(0, v);
          c.bezierCurveTo(130, v + Math.random() * 6 - 3, 350, v - 5, 512, v);
          c.stroke();
        }
        c.fillStyle = "#291216";
        c.fillRect(0, y, 512, 3);
        c.fillStyle = "#a8653b";
        c.fillRect(0, y + 3, 512, 1);
      }
    }),
  );
  const felt = mapped(
    paint(512, 512, (c) => {
      c.fillStyle = "#195249";
      c.fillRect(0, 0, 512, 512);
      for (let k = 0; k < 18000; k++) {
        c.fillStyle = k % 2 ? "#00171027" : "#bbeed519";
        c.fillRect(Math.random() * 512, Math.random() * 512, 1.7, 1);
      }
      for (let r of [97, 100, 224, 236]) {
        c.beginPath();
        c.arc(256, 256, r, 0, TAU);
        c.lineWidth = r === 236 ? 3 : 1;
        c.strokeStyle = "#ceac66";
        c.stroke();
      }
      c.translate(256, 256);
      c.fillStyle = "#d9b971";
      c.font = "27px serif";
      c.textAlign = "center";
      for (let i = 0; i < 16; i++) {
        c.rotate(PI / 8);
        c.fillText("♠♦♣♥"[i % 4], 0, -182);
      }
    }),
  );
  const tavern = group(world);
  tube(tavern, wood, 0, -0.184, 0, 2.15, 0.31, 2.11, 64);
  tube(tavern, brass, 0, -0.065, 0, 2.16, 0.038, 2.16, 64);
  tube(tavern, felt, 0, -0.017, 0, 1.94, 0.034, 1.94, 64);
  hoop(tavern, brass, 0, 0.004, 0, 1.945, 0.014).rotation.x = PI / 2;
  tube(tavern, wood, 0, -1, 0, 0.32, 1.55, 0.63);
  box(tavern, wood, 0, -1.55, 0, 14, 0.12, 14);
  const bottleColors = [0x206e63, 0x57302e, 0x2f4440, 0x8c4222, 0x5b673c];
  const windows = plain(0x397291),
    lights = [];
  for (let j = 0; j < 4; j++) {
    const wall = group(tavern);
    wall.rotation.y = (j * PI) / 2;
    box(wall, 0x4b2321, 0, 1.2, -5.95, 12, 6, 0.1);
    for (let i = -6; i <= 6; i += 2)
      box(wall, oak, i, 1.2, -5.8, 0.16, 6, 0.27);
    for (const h of [-0.1, 0.07, 3.17, 3.42])
      box(wall, 0x794225, 0, h, -5.76, 12, 0.14, 0.21);
    for (let i = -4; i <= 4; i += 4) {
      if (i === 0 && j % 2) {
        box(wall, windows, 0, 1.5, -5.73, 2.72, 2.25, 0.06);
        for (let n = -2; n <= 2; n++)
          box(wall, dark, n * 0.67, 1.5, -5.64, 0.095, 2.4, 0.12);
        for (let n = -2; n <= 2; n++)
          box(wall, dark, 0, 1.5 + n * 0.55, -5.64, 2.79, 0.08, 0.12);
        continue;
      }
      box(wall, 0x26131b, i, 1.52, -5.65, 2.88, 2.7, 0.2);
      for (let k = 0; k < 4; k++) {
        const y = 0.26 + k * 0.72;
        box(wall, wood, i, y, -5.41, 2.95, 0.104, 0.46);
        if (k === 3) break;
        for (let b = 0; b < 8; b++) {
          const x = i - 1.14 + 0.32 * b,
            h = 0.23 + ((b * 21 + k * 13 + j * 6) % 17) * 0.008;
          if ((b + k * 2 + j) % 5 === 0) continue;
          const col = bottleColors[(b + k + j) % 5];
          tube(wall, col, x, y + 0.05 + h / 2, -5.39, 0.087, h, 0.1, 7);
          tube(wall, col, x, y + h + 0.12, -5.39, 0.036, 0.17, 0.056, 7);
          tube(wall, brass, x, y + 0.215 + h, -5.39, 0.042, 0.046, 0.042, 7);
          if (b % 3)
            tube(
              wall,
              0xc88e56,
              x,
              y + h * 0.55,
              -5.39,
              0.102,
              0.084,
              0.102,
              7,
            );
        }
      }
    }
    for (const i of [-1, 1]) {
      const x = i * 2,
        y = 1.68;
      box(wall, dark, x, y, -5.31, 0.38, 0.88, 0.38);
      box(wall, shine, x, y, -5.26, 0.316, 0.65, 0.34);
      tube(wall, brass, x, y + 0.41, -5.24, 0.09, 0.22, 0.35, 6);
      lights.push(glow(wall, x, y, -5, 2.65));
    }
    batch(wall);
  }
  batch(tavern);
  world.add(new T.HemisphereLight(0xffe2cf, 0xb67563, 1.06));
  put(new T.DirectionalLight(0xffe9c4, 1.58), world, 3, 5, 3);
  put(new T.DirectionalLight(0x87baff, 2.1), world, -2, 3, -4);
  const key = put(new T.PointLight(0xffac55, 17, 7, 2), world, 0, 3.46, 0.1);
  const blast = put(new T.PointLight(0xffac53, 0, 3, 2), world);
  const cardMat = {};
  for (const rank of ["back", "A", "K", "Q", "★"]) {
    const map = paint(160, 224, (c) => {
      const back = rank === "back";
      c.fillStyle = "#ffebbc";
      c.fillRect(0, 0, 160, 224);
      c.fillStyle = back ? "#791f22" : "#f2ddb2";
      c.fillRect(5, 5, 150, 214);
      c.strokeStyle = "#e7b25f";
      c.lineWidth = 2;
      c.strokeRect(10, 10, 140, 204);
      c.fillStyle = back
        ? "#efc878"
        : "Q★".includes(rank)
          ? "#a31a22"
          : "#191721";
      c.textAlign = "center";
      c.textBaseline = "middle";
      if (back) {
        c.save();
        c.translate(80, 112);
        c.scale(1, 1.44);
        c.rotate(PI / 4);
        c.strokeRect(-42, -42, 84, 84);
        c.strokeRect(-38, -38, 76, 76);
        c.restore();
      }
      c.font = "bold 83px Georgia,serif";
      c.fillText(back ? "♠" : rank, 80, 117);
      c.font = "bold 33px Georgia,serif";
      c.fillText(back ? "✦" : rank, 29, 35);
      c.fillText(back ? "✦" : rank, 131, 189);
    });
    cardMat[rank] = mapped(map);
  }
  const rect = geometry("card", () => new T.PlaneGeometry(0.245, 0.355));
  function card(p, x = 0, y = 0, z = 0) {
    const q = group(p, x, y, z);
    q.face = mesh(q, rect, cardMat.back, 0, 0, 0.002);
    mesh(q, rect, cardMat.back, 0, 0, -0.002).rotation.y = PI;
    return q;
  }
  const deck = group(world, -0.92, 0, 0.06);
  box(deck, 0xedc690, 0, 0.045, 0, 0.248, 0.088, 0.355);
  card(deck, 0, 0.093, 0).rotation.x = -PI / 2;
  deck.rotation.y = 0.2;
  shade(deck, 0, 0.006, 0, 0.65, 0.79);
  function makeGun(root) {
    const gun = group(root);
    gun.name = "revolver";
    gun.shadow = shade(root, 0, 0.003, 0, 0.77, 0.42);
    oval(gun, 0x68301c, 0, -0.012, 0, 0.061, 0.151, 0.075, 24).rotation.x =
      0.29;
    oval(gun, brass, 0, -0.147, -0.039, 0.053, 0.021, 0.061, 20);
    box(gun, steel, 0, 0.136, 0.078, 0.117, 0.11, 0.285);
    box(gun, gold, 0, 0.211, 0.087, 0.052, 0.022, 0.277);
    for (let s of [-1, 1])
      oval(gun, brass, s * 0.049, -0.035, -0.013, 0.009, 0.032, 0.032);
    for (const [z, r, h, col] of [
      [0.333, 0.048, 0.325, steel],
      [0.495, 0.055, 0.027, gold],
      [0.511, 0.032, 0.012, ink],
    ]) {
      tube(gun, col, 0, 0.164, z, r, h, r, 40).rotation.x = PI / 2;
    }
    for (const z of [0.243, 0.265, 0.464])
      hoop(gun, gold, 0, 0.164, z, 0.048, 0.0035);
    hoop(gun, steel, 0, 0.164, 0.51, 0.041, 0.006);
    box(gun, brass, 0, 0.221, 0.45, 0.02, 0.033, 0.037);
    hoop(gun, steel, 0, 0.025, 0.126, 0.061, 0.012).rotation.y = PI / 2;
    const wheel = group(gun, 0, 0.131, 0.116);
    tube(wheel, steel, 0, 0, 0, 0.109, 0.167, 0.109, 48).rotation.x = PI / 2;
    for (let s of [-1, 1]) {
      hoop(wheel, gold, 0, 0, s * 0.077, 0.108, 0.005);
      for (let j = 0; j < 6; j++) {
        const a = (j * PI) / 3;
        tube(
          wheel,
          ink,
          sin(a) * 0.068,
          cos(a) * 0.068,
          s * 0.086,
          0.028,
          0.008,
          0.028,
          24,
        ).rotation.x = PI / 2;
      }
    }
    for (let j = 0; j < 6; j++) {
      const a = (j * PI) / 3;
      oval(
        wheel,
        0x171924,
        sin(a) * 0.105,
        cos(a) * 0.105,
        0,
        0.019,
        0.019,
        0.061,
        8,
      );
    }
    const hammer = group(gun, 0, 0.164, -0.054);
    box(hammer, gold, 0, 0.044, -0.019, 0.036, 0.096, 0.034).rotation.x = -0.42;
    batch(hammer);
    batch(wheel);
    batch(gun);
    const tip = group(gun, 0, 0.164, 0.517),
      spark = glow(tip, 0, 0, 0, 0.89);
    tip.name = "muzzle";
    return { gun, wheel, hammer, tip, spark };
  }
  function animal(index) {
    const fox = index === 0,
      panda = index === 1,
      bull = index === 2,
      cat = index === 3;
    const fur = [0xe76522, 0xab4228, 0x825042, 0x4c586c][index],
      patch = [0xffc88c, 0xffdfaa, 0xbc7952, 0xacaeb5][index];
    const coat = [0x8d1a33, 0x196160, 0x37405d, 0x5e3666][index],
      shirt = [0x3b1c2c, 0x263034, 0x572829, 0x281e37][index];
    const root = group(world),
      body = group(root, 0, 0.065, 0),
      head = group(body, 0, 1.2, 0.063);
    const chair = group(root, 0, -0.28, -0.42);
    box(chair, wood, 0, 0.37, 0, 1.12, 1.52, 0.12);
    box(chair, 0x651f29, 0, 0.44, 0.06, 1.03, 1.32, 0.14);
    for (let s of [-1, 1]) {
      tube(chair, oak, 0.54 * s, 0.13, 0.05, 0.055, 2.19, 0.068);
      oval(chair, brass, 0.54 * s, 1.25, 0.05, 0.088);
    }
    batch(chair);
    const wide = bull ? 1.14 : 1;
    oval(body, coat, 0, 0.32, -0.02, 0.505 * wide, 0.653, 0.336, 32);
    oval(body, shirt, 0, 0.53, 0.014, 0.5 * wide, 0.441, 0.33);
    oval(body, ivory, 0, 0.65, 0.162, 0.265, 0.323, 0.206);
    tube(body, fur, 0, 0.92, 0, 0.26, 0.25, 0.244, 32);
    for (const s of [-1, 1]) {
      oval(body, coat, s * 0.266, 0.455, 0.2, 0.22, 0.45, 0.144).rotation.z =
        -s * 0.28;
      box(body, shirt, 0.191 * s, 0.626, 0.353, 0.105, 0.537, 0.04).rotation.z =
        -s * 0.42;
      box(
        body,
        brass,
        0.238 * s,
        0.632,
        0.374,
        0.014,
        0.456,
        0.013,
      ).rotation.z = -s * 0.42;
      oval(
        body,
        bull ? 0x9f2421 : shirt,
        s * 0.088,
        0.809,
        0.366,
        0.11,
        0.072,
        0.062,
        8,
      ).rotation.z = 0.28 * s;
    }
    oval(body, gold, 0, 0.806, 0.416, 0.049);
    for (let t = 0; t < 3; t++)
      oval(body, brass, 0, 0.21 + t * 0.139, 0.352, 0.024);
    // The head has separate eyelids, irises, ears, muzzle and jaw.
    const rx = bull ? 0.51 : 0.454,
      ry = bull ? 0.431 : 0.41,
      rz = 0.396;
    oval(head, fur, 0, 0.044, 0, rx, ry, rz, 48);
    // Head-local contact point on the skull, clear of each model's ears, brows and hat brim.
    const [height, depth] = [
      [0.15, 0.152],
      [0.144, 0.143],
      [0.149, 0.182],
      [0.135, 0.162],
    ][index];
    const sideX =
      -rx * Math.sqrt(1 - ((height - 0.044) / ry) ** 2 - (depth / rz) ** 2);
    const temple = group(head, sideX, height, depth);
    temple.name = "temple";
    const eyes = [],
      ears = [],
      brows = [];
    for (let s of [-1, 1]) {
      const ear = group(
        head,
        s * (bull ? 0.419 : 0.283),
        bull ? 0.141 : 0.288,
        0,
      );
      ears.push(ear);
      if (bull) {
        oval(ear, fur, s * 0.08, 0, 0, 0.174, 0.09, 0.095);
        const horn = group(head, s * 0.351, 0.29, -0.038);
        tube(
          horn,
          ivory,
          s * 0.111,
          0.052,
          0,
          0.082,
          0.31,
          0.112,
          24,
        ).rotation.z = -s * 1.19;
        tube(
          horn,
          ivory,
          s * 0.285,
          0.202,
          0,
          0.008,
          0.251,
          0.084,
          24,
        ).rotation.z = -s * 0.43;
        batch(horn);
      } else if (panda) {
        oval(ear, ivory, s * 0.04, 0.053, 0, 0.165, 0.165, 0.092);
        oval(ear, dark, s * 0.04, 0.06, 0.043, 0.119, 0.114, 0.07);
      } else {
        const h = fox ? 0.405 : 0.346;
        tube(ear, fur, 0, 0.101, 0, 0.009, h, 0.197, 20);
        tube(ear, 0x56212a, 0, 0.1, 0.053, 0.006, h * 0.71, 0.138, 20);
        tube(ear, ink, 0, 0.256, 0, 0.007, 0.11, 0.056, 20);
      }
      if (!bull) {
        oval(
          head,
          patch,
          s * 0.267,
          -0.101,
          0.148,
          0.207,
          0.144,
          0.198,
        ).rotation.z = s * 0.304;
        if (!cat)
          tube(
            head,
            patch,
            s * 0.395,
            -0.105,
            0.14,
            0.008,
            0.242,
            0.121,
            16,
          ).rotation.z = -s * 1.21;
      }
      if (panda) {
        oval(
          head,
          dark,
          s * 0.206,
          0.046,
          0.304,
          0.152,
          0.179,
          0.078,
        ).rotation.z = -s * 0.46;
        oval(
          head,
          ivory,
          s * 0.285,
          0.19,
          0.222,
          0.081,
          0.137,
          0.093,
        ).rotation.z = s * 0.51;
      }
      const socket = group(
        head,
        s * (bull ? 0.184 : 0.177),
        bull ? 0.116 : 0.07,
        bull ? 0.363 : panda ? 0.36 : 0.337,
      );
      socket.rotation.y = s * 0.36;
      const eye = group(socket),
        iris = group(eye, 0, 0, 0.053);
      oval(eye, ink, 0, 0, 0, 0.113, 0.102, 0.052);
      oval(eye, 0xffe3ac, 0, -0.006, 0.009, 0.1, 0.087, 0.05);
      oval(iris, cat ? 0x45aba2 : 0xd38328, 0, 0, 0, 0.064, 0.074, 0.024);
      oval(iris, 0x100f1a, 0, 0.004, 0.012, 0.042, 0.062, 0.029);
      oval(iris, pin, -0.015, 0.031, 0.04, 0.014);
      const brow = oval(
        socket,
        panda ? ivory : ink,
        0,
        0.105,
        0.022,
        0.147,
        0.039,
        0.057,
        9,
      );
      eyes.push({ eye, iris });
      brows.push(brow);
      batch(iris);
      batch(eye);
      if (cat)
        for (let j = 0; j < 3; j++)
          box(
            head,
            ivory,
            s * 0.317,
            -0.115 - j * 0.044,
            0.357,
            0.332,
            0.008,
            0.008,
          ).rotation.z = s * (0.21 - 0.17 * j);
    }
    const lip = bull ? 0.381 : fox ? 0.404 : 0.36;
    const jaw = group(head, 0, -0.214, lip - 0.05);
    oval(jaw, patch, 0, -0.027, 0, bull ? 0.226 : 0.147, 0.08, 0.126);
    oval(head, ink, 0, -0.194, lip, bull ? 0.208 : 0.142, 0.046, 0.103);
    if (bull) {
      oval(head, patch, 0, -0.1, 0.351, 0.291, 0.178, 0.206);
      for (const s of [-1, 1])
        oval(head, ink, s * 0.112, -0.083, 0.539, 0.053, 0.036, 0.021);
      hoop(head, gold, 0, -0.174, 0.581, 0.084, 0.019);
    } else {
      for (let s of [-1, 1])
        oval(
          head,
          patch,
          0.078 * s,
          -0.117,
          lip,
          0.131,
          0.109,
          fox ? 0.17 : 0.109,
        );
      oval(
        head,
        ink,
        0,
        -0.065,
        lip + (fox ? 0.155 : 0.093),
        0.098,
        0.065,
        0.062,
        10,
      );
      oval(
        head,
        0x86685d,
        -0.019,
        -0.04,
        lip + (fox ? 0.208 : 0.145),
        0.037,
        0.011,
        0.012,
      );
    }
    if (cat) {
      const hat = group(head, -0.04, 0.337, -0.039);
      hat.rotation.z = 0.12;
      tube(hat, 0x201d32, 0, 0, 0, 0.535, 0.047, 0.54, 48);
      tube(hat, 0x242136, 0, 0.17, 0, 0.333, 0.316, 0.359, 40);
      tube(hat, 0x902442, 0, 0.087, 0, 0.364, 0.094, 0.366, 40);
      box(hat, brass, 0.145, 0.086, 0.332, 0.092, 0.086, 0.038).rotation.y =
        0.36;
      batch(hat);
    } else if (fox) {
      hoop(head, gold, 0.414, -0.11, 0.263, 0.064, 0.013);
      oval(head, gold, 0.414, -0.179, 0.263, 0.026, 0.052, 0.021);
    } else if (panda) {
      tube(head, 0x1a4548, 0, 0.313, 0, 0.273, 0.095, 0.339, 32);
      oval(head, 0x1b4d4e, 0, 0.364, -0.014, 0.294, 0.124, 0.284);
    }
    batch(head);
    batch(body);
    const arms = [-1, 1].map((s) => {
      const arm = group(root),
        fore = group(root),
        hand = group(root);
      tube(arm, shirt, 0, 0.5, 0, 0.137, 1, 0.169, 24);
      oval(arm, shirt, 0, -0.015, 0, 0.172, 0.314, 0.171);
      tube(fore, coat, 0, 0.46, 0, 0.113, 0.93, 0.14, 24);
      oval(fore, coat, 0, 0, 0, 0.141, 0.276, 0.142);
      tube(fore, brass, 0, 0.854, 0, 0.119, 0.054, 0.118, 24);
      tube(fore, ivory, 0, 0.935, 0, 0.117, 0.095, 0.12, 24);
      oval(hand, dark, 0, 0, 0, 0.119, 0.113, 0.119);
      for (let j = 0; j < 3; j++)
        oval(hand, ink, 0.056 * (j - 1), -0.009, 0.071, 0.042, 0.069, 0.079, 8);
      oval(hand, dark, -s * 0.081, 0.041, 0.053, 0.046, 0.061, 0.079);
      const finger = group(hand, -s * 0.041, 0.052, 0.063);
      oval(finger, dark, 0, 0, 0.046, 0.043, 0.042, 0.095);
      batch(arm);
      batch(fore);
      batch(hand);
      return {
        arm,
        fore,
        hand,
        finger,
        s,
        contact: shade(root, 0, 0.011, 0.55, 0.62, 0.58),
      };
    });
    const fan = group(arms[1].hand, 0, 0.058, 0.042);
    const cards = Array.from({ length: 5 }, () => card(fan));
    const weapon = makeGun(root);
    const loose = Array.from({ length: 5 }, (_, k) => {
      const obj = card(root);
      obj.name = "fallen-card-" + k;
      obj.shadow = shade(root, 0, 0.002, 0, 0.48, 0.57);
      return obj;
    });
    body.name = "torso";
    head.name = "head";
    fan.name = "fan";
    arms[0].hand.name = "action-hand";

    return {
      loose,
      chair,
      root,
      body,
      head,
      temple,
      jaw,
      eyes,
      brows,
      ears,
      arms,
      cards,
      fan,
      weapon,
      wide,
      shadow: shade(root, 0, 0.009, 0.72, 1.49, 0.8),
    };
  }
  const cast = [0, 1, 2, 3].map(animal);
  for (const a of cast) {
    const surfaces = [];
    a.root.traverse((o) => {
      const reduced = distant.get(o.geometry);
      if (reduced) surfaces.push([o, o.geometry, reduced]);
    });
    a.setDetail = (near) => {
      if (a.near === near) return;
      a.near = near;
      for (const [o, full, reduced] of surfaces)
        o.geometry = near ? full : reduced;
    };
  }
  const pile = Array.from({ length: 3 }, () => card(world));
  const midShadow = shade(world, 0, 0.002, -0.39, 1.42, 0.83);
  // Cards move from the shoe to each player's wrist during the deal.
  const incoming = Array.from({ length: 4 }, () => card(world));
  const from = vec(),
    dest = vec();
  function dealFlight(a, i, t) {
    const c = incoming[i],
      dt = t - 0.044 * i,
      progress = (dt / 0.172) % 1;
    c.visible = dt > 0 && dt < 0.86 && !state.ps[i].dead;
    if (!c.visible) return;
    const k = Math.floor(dt / 0.172);
    a.cards[k].getWorldPosition(dest);
    if (i === state.me && mode === "play") dest.set(0, 0.25, 1.62);
    c.position.copy(from.set(-0.92, 0.105, 0.06)).lerp(dest, progress);
    c.position.y += 0.94 * progress * (1 - progress);
    c.rotation.order = "YXZ";
    c.rotation.set(PI / 2, 0.2, 0);
    c.quaternion.slerp(a.cards[k].getWorldQuaternion(qTemp), smooth(progress));
  }
  const up = vec(0, 1, 0),
    axis = vec(),
    sh = vec(),
    elbow = vec(),
    goal = vec();
  function connect(o, a, b) {
    axis.subVectors(b, a);
    o.position.copy(a);
    o.scale.y = axis.length();
    o.quaternion.setFromUnitVectors(up, axis.normalize());
  }
  function reach(a, limb, x, y, z) {
    const { s, arm, fore, hand, contact } = limb;
    sh.set(0.438 * s * a.wide, 0.662, 0)
      .applyQuaternion(a.body.quaternion)
      .add(a.body.position);
    goal.set(x, y, z);
    hand.position.copy(goal);
    // Solve the two-link arm in the shoulder–wrist plane with an outward elbow pole.
    axis.subVectors(goal, sh);
    const dist = axis.length();
    axis.normalize();
    elbow.set(0.75 * s, -1, -0.26);
    elbow.addScaledVector(axis, -axis.dot(elbow)).normalize();
    elbow
      .multiplyScalar(
        Math.sqrt(Math.max(0.002, 0.525 ** 2 - (dist * dist) / 4)),
      )
      .addScaledVector(axis, dist * 0.5)
      .add(sh);
    elbow.y = Math.max(elbow.z > 0.36 ? 0.127 : -0.01, elbow.y);
    connect(arm, sh, elbow);
    connect(fore, elbow, goal);
    contact.position.set(x, 0.013, z);
    contact.scale.setScalar(Math.max(0.1, 0.66 - y * 0.7));
  }
  let state = null,
    mode = "hall",
    origin = 0,
    choice = 0,
    slow = false,
    tilt = 0,
    look = 0;
  const dummy = { me: 3, turn: 0, ps: [0, 1, 2, 3].map(() => ({ count: 5 })) };
  const place = vec(),
    aim = vec(),
    focus = vec();
  function enter(data, kind, start = performance.now(), reduced = false) {
    state = data || dummy;
    mode = kind;
    origin = start;
    slow = reduced;
    choice = 0;
    const n = state.ps.length;
    cast.forEach((a, i) => {
      const rel = (i - state.me + n) % n;
      const angle =
        kind === "hall"
          ? [0, 1.31, -1.31, PI][i]
          : rel === 0
            ? PI
            : n === 2
              ? 0
              : n === 3
                ? [0, 0.77, -0.77][rel]
                : [0, 1.14, 0, -1.14][rel];
      a.root.rotation.y = angle;
      a.root.position.set(-sin(angle) * 2.43, 0, -cos(angle) * 2.43);
      incoming[i].visible = false;
      a.root.visible = i < n;
      a.root.updateMatrixWorld(true);
    });
    sampleMotion();
    resize();
  }
  function local(out, i, x, y, z) {
    const p = cast[i].root;
    return out.set(x, y, z).applyQuaternion(p.quaternion).add(p.position);
  }
  // Work in avatar space so rotating seats or the camera cannot change the pose.
  const wrist = vec(),
    offset = vec(),
    contact = vec(),
    propRest = vec(-0.793, 0.104, 0.624);
  const handOffset = vec(0, -0.028, -0.014),
    aimRotation = new T.Quaternion(),
    headFrame = new T.Quaternion();
  const holdAngle = new T.Quaternion().setFromEuler(
    new T.Euler(-0.14, 1.92, -0.065, "YXZ"),
  );
  const setDown = new T.Quaternion().setFromEuler(
    new T.Euler(0, 0.28, PI / 2, "YXZ"),
  );
  // The animation is a function of server time, including after a late poll or resume.
  // Sample the animated joints at release rather than using the previous drawn frame.
  const impact = 3.84,
    letGo = 0.105,
    loseCards = 0.17,
    tableHit = 1.04;
  const releaseAngle = new T.Quaternion().setFromEuler(
    new T.Euler(0, 1.16, PI / 2, "YXZ"),
  );
  const away = vec(-0.88, 0.46, 0.35),
    landing = vec(-0.934, 0.115, 1.212);
  const qTemp = new T.Quaternion(),
    inverseRoot = new T.Quaternion();
  function inSeat(root, obj) {
    const pos = root.worldToLocal(obj.getWorldPosition(vec()));
    root.getWorldQuaternion(inverseRoot).invert();
    return {
      pos,
      rot: obj.getWorldQuaternion(new T.Quaternion()).premultiply(inverseRoot),
    };
  }
  function sampleMotion() {
    for (const a of cast) {
      a.loss = null;
      for (const c of a.loose) {
        c.visible = false;
        c.shadow.visible = false;
      }
    }
    if (mode === "judge" && state.penalty.dead) {
      const i = state.penalty.i,
        a = cast[i],
        sample = (d) =>
          pose(a, i, origin * 0.001 + impact + d, impact + d, true);
      sample(letGo);
      const gun = inSeat(a.root, a.weapon.gun);
      sample(loseCards);
      const cards = a.cards.slice(0, state.ps[i].count).map((c, k) => {
        const snapshot = inSeat(a.root, c);
        const u = state.ps[i].count === 1 ? 0.5 : k / (state.ps[i].count - 1);
        snapshot.end = vec(
          0.397 + u * 0.393,
          0.006 + k * 0.005,
          1.755 - u * 0.488,
        );
        snapshot.flat = new T.Quaternion().setFromEuler(
          new T.Euler(PI / 2, 0.67 - u * 1.26, 0, "YXZ"),
        );
        return snapshot;
      });
      a.loss = { gun, cards };
    }
    if ((mode === "play" || mode === "demo") && state.last) {
      const i = state.last.i,
        a = cast[i];
      for (let k = 0; k < state.last.n; k++) {
        const t = throwTime(k);
        pose(a, i, origin * 0.001 + t, t, false);
        const obj = a.arms[0].hand,
          c = pile[k];
        c.start = obj.localToWorld(graspPoint(k));
        c.launch = obj.getWorldQuaternion(new T.Quaternion());
      }
    }
  }
  function planFall(dt) {
    // The upper body stops against the chair, then accelerates forward. A short,
    // damped rebound leaves the cheek resting on the table.
    const back = step(dt, 0.014, 0.225) * (1 - step(dt, 0.35, 0.866));
    const u = clamp((dt - 0.426) / (tableHit - 0.426)),
      d = Math.max(0, dt - tableHit);
    const down = u * u * (1 - 0.05 * Math.exp(-d * 12) * Math.abs(sin(24 * d)));
    return {
      back,
      down,
      neck: step(dt, 0, 0.15) * (1 - step(dt, 0.287, 0.648)),
      limp: step(dt, 0.36, 0.805),
    };
  }
  function dropObjects(a, dt) {
    const { gun, cards } = a.loss;
    if (dt >= letGo) {
      const obj = a.weapon.gun,
        d = dt - letGo;
      const duration = Math.sqrt((2 * (gun.pos.y - landing.y)) / 9.81);
      const u = clamp(d / duration),
        after = Math.max(0, d - duration);
      const slide = 1 - Math.exp(-after * 12);
      obj.position.lerpVectors(gun.pos, landing, 0.84 * u + 0.16 * slide);
      obj.position.y =
        lerp(gun.pos.y, landing.y, u * u) +
        0.055 * Math.abs(sin(after * 22)) * Math.exp(-after * 11);
      obj.quaternion.copy(gun.rot).slerp(releaseAngle, step(u, 0, 1));
      obj.rotateZ(
        0.13 * sin(PI * u) + 0.13 * sin(after * 27) * Math.exp(-after * 12),
      );
      obj.rotateY(0.25 * sin(PI * u));
      // The barrel and butt have different radii. Neither may swing below the felt.
      const tipY = offset
        .set(0, 0.164, 0.517)
        .applyQuaternion(obj.quaternion).y;
      const buttY = offset
        .set(0, -0.147, -0.039)
        .applyQuaternion(obj.quaternion).y;
      obj.position.y = Math.max(obj.position.y, 0.055 - tipY, 0.062 - buttY);
    }
    for (let k = 0; k < cards.length; k++) {
      const source = cards[k],
        obj = a.loose[k],
        d = dt - loseCards;
      obj.visible = obj.shadow.visible = d >= 0;
      if (d < 0) continue;
      const duration = 0.365 + 0.029 * k,
        u = clamp(d / duration),
        after = Math.max(0, d - duration);
      const glide = 0.82 * (1 - (1 - u) ** 1.26) + 0.18 * step(after, 0, 0.21);
      obj.position.lerpVectors(source.pos, source.end, glide);
      obj.position.y =
        lerp(source.pos.y, source.end.y, u * u) +
        (0.078 + 0.01 * k) * sin(u * PI) +
        0.016 * Math.abs(sin(after * 26)) * Math.exp(-after * 14);
      obj.quaternion.copy(source.rot).slerp(source.flat, step(u, 0.03, 1));
      obj.rotateZ((k % 2 ? 1 : -1) * (0.42 + 0.025 * k) * sin(u * PI));
      obj.rotateY(0.32 * sin(TAU * u + k * 0.69) * sin(u * PI));
      // Project the four corners on the vertical axis to catch the first contacting edge.
      const normal = offset
        .copy(up)
        .applyQuaternion(qTemp.copy(obj.quaternion).invert());
      const edge =
        0.1225 * Math.abs(normal.x) +
        0.1775 * Math.abs(normal.y) +
        0.002 * Math.abs(normal.z);
      obj.position.y = Math.max(edge + 0.002, obj.position.y);
      obj.shadow.position.set(obj.position.x, 0.002, obj.position.z);
      obj.shadow.scale
        .set(0.48, 0.57, 1)
        .multiplyScalar(1 - 0.78 * clamp(obj.position.y / 0.55));
    }
  }
  const pickUp = 0.186,
    throwTime = (k) => 0.338 + k * 0.054;
  function graspPoint(k) {
    return vec(0.023 * k, 0.078, 0.145 + 0.009 * k);
  }
  function holdProp(a, action, grip, aimGun, recoil, release) {
    const { gun, tip } = a.weapon;
    // Solve the wrist from the rendered barrel end rather than moving the hand
    // and the prop on separate paths. Apply kick only after the impact frame.
    headFrame.multiplyQuaternions(a.body.quaternion, a.head.quaternion);
    contact
      .copy(a.temple.position)
      .applyQuaternion(a.head.quaternion)
      .add(a.head.position);
    contact.applyQuaternion(a.body.quaternion).add(a.body.position);
    aimRotation.copy(headFrame).multiply(holdAngle);
    offset.copy(tip.position).applyQuaternion(aimRotation);
    contact.sub(offset);
    const lift = aimGun;
    gun.quaternion.slerp(aimRotation, lift);
    gun.position.lerp(contact, lift);
    const arc = 4 * lift * (1 - lift);
    gun.position.x -= 0.116 * arc;
    gun.position.z += 0.105 * arc;
    if (recoil) {
      gun.position.addScaledVector(away, recoil * 0.15);
      gun.rotateX(-recoil * 0.26);
    }
    wrist.copy(handOffset).applyQuaternion(gun.quaternion).add(gun.position);
    const weight = grip * (1 - release);
    wrist.lerp(action.hand.position, 1 - weight);
    reach(a, action, wrist.x, wrist.y, wrist.z);
    action.hand.quaternion.slerp(gun.quaternion, weight);
  }
  function pose(a, i, time, t, judge) {
    const { body, head, jaw, arms, ears, eyes, brows, cards, fan, weapon } = a;
    const p = state.ps[i],
      isMe = i === state.me;
    const accused = judge && state.penalty.i === i,
      call = judge && state.penalty.caller === i,
      active = !judge && state.turn === i;
    const playing = mode === "play" || mode === "demo",
      throwing = playing && state.last?.i === i,
      deal = playing && !state.last;
    const fired = accused && state.penalty.dead;
    const dt = fired ? t - impact : p.dead ? 3 : -1;
    const { back, down: dropped, neck, limp } = planFall(dt);
    const relax = step(dt, 0.21, 0.86),
      release = step(dt, letGo, 0.538);
    const still = 1 - relax;
    const recoil = accused
      ? (fired ? 1 : 0.16) *
        step(t, impact, impact + 0.1) *
        (1 - step(t, impact + 0.12, impact + 0.44))
      : 0;
    const exhale = accused && !fired ? sin(PI * clamp((t - impact) / 1.15)) : 0;
    const draw = accused ? step(t, 2.04, 2.52) * (1 - step(t, 4.1, 4.98)) : 0;
    const aimGun = accused
      ? step(t, 2.91, 3.54) * (1 - step(t, 4.07, 4.62))
      : 0;
    const point = call ? step(t, 0, 0.24) * (1 - step(t, 0.55, 0.96)) : 0;
    const grab = throwing ? step(t, 0, 0.22) * (1 - step(t, 0.22, 0.46)) : 0;
    const reachOut = throwing
      ? step(t, 0.225, 0.46) * (1 - step(t, 0.54, 1.03))
      : 0;
    const breathe = still * sin(2 * time + 1.6 * i),
      nervous = active ? 1 : 0.37;
    const fidget = still * nervous * sin(time * 3.45 + i * 4),
      take = deal ? step(t, 0, 0.74) : 1;
    const watch = judge
      ? t < 1.91
        ? state.last.i
        : state.penalty.i
      : state.turn;
    focus
      .subVectors(cast[watch].root.position, a.root.position)
      .applyAxisAngle(up, -a.root.rotation.y);
    const yaw = watch === i ? 0 : Math.atan2(focus.x, focus.z);
    const peer =
      mode === "hall"
        ? 0.22 * sin(time * 0.64 + i * 2) + 0.14
        : Math.min(0.72, Math.max(-0.72, yaw));
    const tilt = [1.1003, 1.1481, 1.1422, 1.0368][i];
    const baseline =
      0.046 +
      0.025 * breathe +
      point * 0.25 +
      reachOut * 0.19 +
      grab * 0.07 +
      exhale * 0.24;
    body.rotation.set(
      lerp(baseline, tilt, dropped),
      0.085 * back,
      -0.034 * dropped - 0.044 * point,
    );
    body.position.y =
      0.065 + 0.015 * breathe - 0.038 * exhale + 0.018 * dropped - 0.042 * back;
    head.rotation.set(
      lerp(
        0.038 +
          0.041 * fidget +
          0.18 * grab +
          0.24 * draw -
          0.38 * aimGun +
          0.19 * exhale +
          (judge ? 0.19 * step(t, 0.58, 0.88) * (1 - step(t, 1.73, 2.12)) : 0),
        0.012,
        limp,
      ),
      (peer * (1 - point * 0.31) + 0.055 * sin(time * 1.45 + i) - draw * 0.16) *
        still -
        1.04 * step(dt, 0.52, 1.0),
      (0.046 * sin(time * 1.6 + i) + 0.17 * aimGun) * still -
        0.109 * dropped -
        0.14 * point +
        0.185 * back,
    );
    jaw.rotation.x =
      point * (0.34 + sin(t * 28) * 0.14) +
      reachOut * 0.12 +
      recoil * 0.4 +
      0.17 * back;
    const blink = (time + 1.8 * i + 1.4) % 4.3;
    for (let k = 0; k < 2; k++) {
      const s = k * 2 - 1,
        { eye, iris } = eyes[k];
      eye.scale.y = Math.max(
        0.06,
        1 -
          Math.max(
            1 - Math.abs(blink - 0.11) * 9,
            step(dt, 0.058, 0.127),
            exhale,
            recoil,
            aimGun * 0.24,
          ),
      );
      iris.position.x = 0.026 * peer - 0.008 * s + 0.006 * sin(time * 1.3);
      iris.position.y = -0.017 * draw - 0.008 * active;
      ears[k].rotation.z =
        -s *
        (0.4 +
          0.043 * still * sin(time * 2.8 + i + k) +
          0.41 * dropped +
          0.24 * draw +
          0.45 * recoil);
      brows[k].rotation.z =
        s *
        (0.15 + point * 0.45 + active * 0.13 + aimGun * 0.28 + 0.062 * fidget);
      brows[k].position.y =
        0.105 + 0.011 * breathe - 0.028 * point + recoil * 0.058;
    }
    // Local player keeps the interactive HUD hand. Only their arms appear in the table camera.
    const pov = playing && isMe;
    a.chair.visible = !pov;
    body.visible = !pov;
    a.shadow.visible = !pov;
    const showHand = !pov || (throwing && t < 0.97) || choice > 0;
    const risk = accused ? step(t, 1.7, 2.08) : 0;
    const hold =
      (0.528 +
        0.022 * breathe +
        0.025 * fidget +
        0.046 * active +
        0.09 * grab +
        0.023 * (isMe ? choice : 0)) *
      (1 - 0.68 * risk);
    const rest = p.count
      ? hold
      : throwing
        ? lerp(hold, 0.133, step(t, 0.29, 0.69))
        : 0.133;
    const slip = step(dt, 0.168, 0.55),
      spread = step(dt, 0.043, 0.41);
    const cardY = 0.115 + (rest - 0.115) * take + 0.147 * step(dt, 0.035, 0.18);
    reach(
      a,
      arms[1],
      0.34 + 0.075 * fidget + 0.434 * spread,
      lerp(cardY, 0.13, slip) + 0.026 * sin(PI * step(dt, 0.55, 0.68)),
      0.62 + 0.09 * grab + 0.117 * slip,
    );
    arms[1].hand.rotation.set(0.29 * slip, -0.245 * slip, -0.92 * slip);
    arms[1].finger.scale.z = 1 + 0.82 * step(dt, 0.09, 0.22);

    fan.rotation.set(
      -0.17 + 0.034 * fidget + 0.86 * dropped,
      0.02 + 0.1 * breathe,
      -0.18 + 0.09 * fidget,
    );
    let count =
      dt >= loseCards && (!fired || a.loss)
        ? 0
        : p.count + (throwing && t < pickUp ? state.last.n : 0);
    if (deal)
      count = Math.min(count, Math.max(0, Math.floor((t - 0.044 * i) / 0.172)));
    // The old cards slide aside while each incoming card approaches.
    const closing =
      throwing && t >= pickUp ? state.last.n * (1 - step(t, pickUp, 0.39)) : 0;
    const arrivals = (t - 0.044 * i) / 0.172;
    const spreadCount =
      count +
      closing +
      (deal && count < 5 ? step(arrivals - count, 0.42, 1) : 0);
    cards.forEach((c, k) => {
      c.visible = k < count;
      const offset = k - (spreadCount - 1) * 0.5;
      c.position.set(0.084 * offset, 0.124 - 0.014 * offset ** 2, 0.012 * k);
      c.rotation.z = -offset * 0.258;
    });
    const action = arms[0],
      lead = call ? Math.min(0.46, Math.max(-0.46, yaw)) * 0.58 : 0;
    const x = lerp(
      lerp(-0.537, 0.07, grab) + 0.176 * reachOut + lead * point + 0.103 * draw,
      -0.62,
      release,
    );
    const y =
      lerp(
        0.138 +
          0.272 * reachOut +
          0.39 * grab +
          0.624 * point +
          0.514 * draw +
          0.017 * fidget,
        0.13,
        release,
      ) +
      0.023 * sin(PI * step(dt, 0.538, 0.63));
    const z = lerp(
      0.765 - 0.109 * grab + 0.322 * reachOut + 0.332 * point - 0.087 * draw,
      0.595,
      release,
    );
    reach(a, action, x, y, z);
    if (pov && showHand && !throwing) {
      reach(a, action, -0.57 - 0.045 * choice, 0.19 + 0.025 * choice, 0.81);
    }
    action.hand.rotation.set(
      -point * 0.25 - 0.49 * draw * (1 - release),
      lead * point * 1.7,
      0.23 * point + 0.8 * release,
    );
    action.finger.scale.z = 1 + 1.61 * point + 0.62 * release;
    for (const arm of arms) {
      arm.arm.visible = !pov;
      arm.hand.visible =
        arm.fore.visible =
        arm.contact.visible =
          showHand && (!pov || arm.s === -1);
    }
    const { gun, wheel, tip, hammer, spark } = weapon;
    const grip = accused
      ? step(t, 1.93, 2.19) * (fired ? 1 : 1 - step(t, 4.93, 5.09))
      : 0;
    gun.visible = !pov;
    gun.position.set(x, y + 0.029, z + 0.042).lerp(propRest, 1 - grip);
    gun.rotation.set(
      -draw * 0.25,
      lerp(0.28, 0.67, draw),
      lerp(PI / 2, 0.15, grip),
      "YXZ",
    );
    if (accused && grip > 0) {
      if (release < 1) holdProp(a, action, grip, aimGun, recoil, release);
    } else if (!grip) gun.quaternion.copy(setDown);
    if (fired && a.loss) dropObjects(a, dt);
    if (p.dead && !fired) {
      gun.position.copy(landing);
      gun.quaternion.copy(releaseAngle);
    }
    const shadePoint = offset
      .set(0, 0.127, 0.17)
      .applyQuaternion(gun.quaternion)
      .add(gun.position);
    gun.shadow.visible = gun.visible && shadePoint.y < 0.65;
    gun.shadow.position.set(shadePoint.x, 0.003, shadePoint.z);
    gun.shadow.rotation.z = Math.atan2(
      -axis.set(0, 0, 1).applyQuaternion(gun.quaternion).z,
      axis.x,
    );
    gun.shadow.scale
      .set(0.89, 0.42, 1)
      .multiplyScalar(1 - 0.77 * clamp(shadePoint.y / 0.65));
    // Prop and hand solves end before the backward snap of the spine and neck.
    body.rotation.x -= 0.598 * back;
    head.rotation.x -= 0.444 * neck;
    a.shadow.position.z = 0.72 + 0.49 * dropped;
    a.shadow.scale.set(1.49 + 0.35 * dropped, 0.8 + 0.63 * dropped, 1);
    wheel.rotation.z = accused
      ? TAU * 3 * (1 - (1 - clamp((t - 2.06) / 0.96)) ** 2)
      : 0;
    hammer.rotation.x = accused
      ? -0.75 * step(t, 3.12, 3.52) * (1 - step(t, 3.81, 3.86))
      : 0;
    spark.visible = fired && t >= impact && t < impact + 0.132;
    if (spark.visible) {
      tip.getWorldPosition(blast.position);
      blast.intensity = 5 * (1 - step(t, impact + 0.022, impact + 0.132));
    }
    return dropped;
  }
  function tableCards(t, judge) {
    const last = state.last,
      n = last?.n ?? last?.cards?.length ?? 0;
    const flip = judge ? step(t, 0.83, 1.34) : 0;
    midShadow.visible = !!n && (judge || t > 0.65);
    midShadow.position.z = -0.39 * (1 - flip);
    for (let k = 0; k < pile.length; k++) {
      const c = pile[k];
      c.visible = k < n;
      if (!c.visible) continue;
      const dt = t - throwTime(k);
      const v = judge ? 1 : clamp(dt / 0.483),
        d = k - (n - 1) * 0.5;
      c.face.material = last.cards ? cardMat[last.cards[k]] : cardMat.back;
      if (!judge && dt < 0) {
        c.visible = t >= pickUp;
        if (!c.visible) continue;
        const actor = cast[last.i],
          hand = actor.arms[0].hand;
        const picked = actor.cards[state.ps[last.i].count + k];
        const transfer = step(t, pickUp, 0.287);
        picked
          .getWorldPosition(c.position)
          .lerp(hand.localToWorld(graspPoint(k)), transfer);
        picked
          .getWorldQuaternion(c.quaternion)
          .slerp(hand.getWorldQuaternion(qTemp), transfer);
        continue;
      }
      if (!judge) place.copy(c.start);
      else place.set(0, 0, 0);
      c.position.set(
        lerp(place.x, d * lerp(0.102, 0.295, flip), v),
        lerp(place.y, 0.008 + 0.005 * k, v) +
          v * (1 - v) * 1.41 +
          sin(flip * PI) * 0.19,
        lerp(place.z, 0.024 * d - 0.39 * (1 - flip), v),
      );
      c.rotation.order = "YXZ";
      c.rotation.set(PI / 2 - PI * flip, 0.196 * d * (1 - flip), 0);
      if (!judge && v < 1) c.quaternion.slerp(c.launch, 1 - smooth(v));
    }
  }
  function camera(t, time, w, h, judge) {
    const aspect = w / h,
      portrait = aspect < 1;
    if (mode === "demo") {
      const i = state.last?.i ?? state.turn;
      local(place, i, 1.16 - 0.32 * step(t, 0, 1.05), 1.42, 3.53);
      local(
        aim,
        i,
        -0.04,
        0.84 - 0.52 * step(t, 0.38, 1.03) * (state.last ? 1 : 0),
        0.62 + 0.5 * step(t, 0.42, 0.85) * (state.last ? 1 : 0),
      );
      cam.fov = portrait ? 64 : 44;
    } else if (mode === "hall") {
      place.set(
        1.23 + 0.173 * sin(time * 0.34),
        1.56 + 0.071 * cos(time * 0.39),
        0.91,
      );
      aim.set(portrait ? -0.17 : -0.96, portrait ? 0.27 : 0.993, -2.31);
      cam.fov = portrait ? 59 : 35.5;
    } else if (!judge) {
      const push = state.last ? sin(PI * clamp(t / 1.28)) : 0;
      const lateral = state.last ? cast[state.last.i].root.position.x : 0;
      place.set(
        0.04 * sin(time * 0.73) + tilt * 0.51,
        1.98 + 0.026 * cos(time * 0.63) + look * 0.176,
        5.16 - 0.166 * push,
      );
      aim.set(
        0.073 * lateral * push,
        0.32 + 0.014 * push * Math.exp(-Math.abs(t - 0.8) * 13) * sin(t * 51),
        -0.35,
      );
      cam.fov = Math.max(
        36,
        (2 * Math.atan((state.ps.length === 4 ? 0.545 : 0.48) / aspect) * 180) /
          PI,
      );
    } else {
      const i = state.penalty.i,
        j = state.penalty.caller;
      if (t < 0.77) {
        local(place, j, -0.59, 1.19, 2.75 - 0.21 * step(t, 0, 0.73));
        local(aim, j, 0, 1.02, 0.26);
        cam.fov = portrait ? 61 : 41;
      } else if (t < 2.04) {
        const d = 1.04 + 0.18 * (1 - step(t, 0.74, 1.16));
        place.set(0.001, d, 0.32);
        aim.set(0, 0, 0);
        cam.fov = Math.max(35, (2 * Math.atan(0.51 / aspect) * 180) / PI);
      } else if (t < 3.0) {
        const { wheel } = cast[i].weapon;
        wheel.getWorldPosition(aim);
        local(place, i, -1.28, 0.98, 1.39 + 0.125 * cos(t * 3));
        cam.fov = portrait ? 53 : 29;
      } else {
        const drop = state.penalty.dead ? step(t, 4.265, 4.915) : 0;
        const pull = state.penalty.dead ? step(t, 3.84, 4.14) : 0;
        const kick = state.penalty.dead
          ? Math.max(0, 1 - (t - 3.84) * 3.12) * (t >= 3.84)
          : 0;
        local(
          place,
          i,
          -0.98 + 0.5 * step(t, 3, 4.72) - 0.59 * drop,
          1.38 + 0.345 * pull + 0.412 * drop,
          2.34 + 0.55 * pull + 0.61 * drop,
        );
        local(
          aim,
          i,
          -0.26 + 0.241 * drop,
          1.18 - 0.755 * drop - 0.103 * pull,
          0.21 - 0.132 * pull + 0.921 * drop,
        );
        place.y += sin(t * 80) * kick * 0.085;
        place.x += cos(t * 67) * kick * 0.086;
        cam.fov = portrait
          ? Math.max(
              65,
              (2 * Math.atan((0.432 + 0.047 * pull) / aspect) * 180) / PI,
            )
          : 46 + pull * 2;
      }
    }
    cam.position.copy(place);
    cam.aspect = aspect;
    cam.lookAt(aim);
    cam.updateProjectionMatrix();
  }
  let width = 0,
    height = 0,
    density = 1.5,
    changed = true,
    lastFrame = 0,
    avg = 26,
    frames = 0,
    budget = 980000;
  function resize() {
    changed = true;
  }
  let paused = false;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    paused = true;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    paused = false;
    resize();
  });
  host.refreshTable = resize;
  window.addEventListener("resize", resize);
  if (window.ResizeObserver) new ResizeObserver(resize).observe(host);
  function frame(now) {
    requestAnimationFrame(frame);
    if (paused || document.hidden || !state) return;
    let dt = now - lastFrame;
    if (!changed) {
      const idle =
        mode === "hall" ||
        (mode === "judge" && now - origin > 5500) ||
        (mode === "play" && now - origin > 1450);
      if (slow || dt < (idle ? 32 : 15)) return;
    }
    if (dt < 2500 && dt > 0 && !slow) {
      avg = avg * 0.8 + Math.min(dt, 200) * 0.2;
      if (++frames % 12 === 0 && avg > 53 && density > 0.67) {
        density = Math.max(0.66, density * 0.8);
        budget = Math.max(260000, budget * 0.73);
        changed = true;
      } else if (frames % 160 === 0 && avg < 25 && density < 1.46) {
        density = Math.min(1.5, density * 1.125);
        budget = Math.min(980000, budget * 1.19);
        changed = true;
      }
    }
    lastFrame = now;
    if (changed) {
      width = host.clientWidth;
      height = host.clientHeight;
      if (!width || !height) return;
      if (mode === "play") {
        const vertical = document.documentElement.classList.contains("upright");
        const view = host.tableView || { top: 0, height };
        const top = vertical ? 96 : view.height * 0.1;
        const bottom = vertical
          ? (
              document
                .querySelector("main")
                .style.getPropertyValue("--table") || ""
            ).replace("px", "") *
              1 +
            46
          : view.height * 0.804;
        height = Math.max(130, bottom - top);
        canvas.style.top = view.top + top + "px";
      } else canvas.style.top = "0";
      canvas.style.height = height + "px";
      const ratio = Math.min(
        devicePixelRatio || 1,
        density,
        Math.sqrt(budget / (width * height)),
      );
      gfx.setSize(Math.ceil(width * ratio), Math.ceil(height * ratio), false);
      changed = false;
    }
    const time = slow ? 0 : now * 0.001,
      t = slow ? 9 : Math.max(0, (now - origin) * 0.001),
      judge = mode === "judge";
    blast.intensity = 0;
    key.intensity = 17 + 0.31 * sin(3.48 * time) + 0.18 * cos(7 * time);
    lights.forEach((s, i) =>
      s.scale.setScalar(2.5 + 0.125 * sin(time * 3 + i)),
    );
    cast.forEach((a, i) => {
      if (a.root.visible) {
        const close = judge
          ? t < 0.77
            ? state.penalty.caller
            : state.penalty.i
          : mode === "hall"
            ? 0
            : mode === "demo"
              ? (state.last?.i ?? state.turn)
              : -1;
        a.setDetail(i === close);
        pose(a, i, time, t, judge);
        if ((mode === "play" || mode === "demo") && !state.last)
          dealFlight(a, i, t);
      }
    });
    tableCards(t, judge);
    camera(t, time, width, height, judge);
    gfx.render(world, cam);
  }
  enter(null, "hall");
  requestAnimationFrame(frame);
  return {
    enter,
    resize,
    choose(n) {
      choice = n;
    },
    look(x, y) {
      tilt = x;
      look = y;
    },
  };
}
