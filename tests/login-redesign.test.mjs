import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import test from 'node:test';
const read = path => readFile(new URL(`../${path}`, import.meta.url));
const [login, css, accent, icons] = await Promise.all(['src/pages/Login.tsx', 'src/pages/login.css', 'src/pages/maono-login-accent.css', 'src/pages/LoginIcon.tsx'].map(async path => String(await read(path))));
const hash = value => createHash('sha256').update(value).digest('hex');

test('login preserves the original auth and redirect flow with repeat-submit and error-focus guards', () => {
  let logic = login.slice(login.indexOf('function safeNextPath'), login.indexOf('  const pageStyle'));
  // Reverse only the reviewed submit guard, redundant pre-submit abort and error
  // focus change. All other logic, including abort on unmount, keeps its original digest.
  const submit = '    event.preventDefault();';
  const controller = '    const directController = new AbortController();';
  const restore = '        setSubmitting(false);';
  for (const [current, original] of [
    [`${submit}\n    if (submitting || redirecting || directLoginControllerRef.current) return;`, submit],
    [controller, `    directLoginControllerRef.current?.abort();\n${controller}`],
    [`${restore}\n        form.querySelector<HTMLInputElement>('[name="password"]')?.focus();`, restore],
  ]) {
    assert.equal(logic.split(current).length, 2, `expected exactly one occurrence of ${current.trim()}`);
    logic = logic.replace(current, original);
  }
  assert.equal(hash(logic), 'a9f37670a53e97b8320dd8b2e4f92b0b3b16cc9c10ea976c2ab72bef0bccf8cd');
  assert.match(login, /<form onSubmit=\{handleSubmit\}/);
  assert.match(login, /disabled=\{submitting \|\| redirecting\}/);
});

test('login uses the original logo and a byte-identical local copy of the approved background', async () => {
  assert.equal(hash(await read('src/assets/images/Logo_Maono.png')), 'd139b392a12fad6edcbfe0695305c6722977c77215462271800099e5e9ae8082');
  assert.equal(hash(await read('src/assets/images/login-background-maono.webp')), 'd72bca3b68c35b7502ae367207c18d0d00d3a585eb82cfb796757a8b0b34735d');
  // Original artwork from https://pub-56c14c350e6c453c98cb6275d38db861.r2.dev/Piramides_Maono.png
  assert.equal(hash(await read('public/images/Piramides_Maono.png')), '5cb18c9b53cf0e1480c96753712f3c87da62d0317cfb4edc648dbf459369d7b2');
  assert.ok(login.includes('"/images/Piramides_Maono.png"'));
  assert.ok(String(await read('index.html')).includes('url("/images/Piramides_Maono.png")'));
});

test('minimal copy, semantic labels and icon-only visibility button follow the approved design', () => {
  assert.match(login, />ACESSE SUA CONTA<\/h1>/);
  assert.match(login, />Entre para continuar na Maõno Maps\.<\/p>/);
  assert.match(login, /<label[^>]+htmlFor="maono-login-email">E-mail<\/label>/);
  assert.match(login, /<label[^>]+htmlFor="maono-login-password">Senha<\/label>/);
  assert.match(login, /placeholder="seu e-mail"/);
  assert.match(login, /placeholder="sua senha"/);
  assert.match(login, /name=\{showPassword \? "eye" : "eye-off"\}/);
  assert.doesNotMatch(login, /showPassword \? "ocultar" : "ver"/);
  assert.match(icons, /aria-hidden="true" focusable="false"/);
  assert.match(css, /clip-path: inset\(50%\)/);
  assert.match(accent, /data-visible="false"[^}]+opacity: 0\.68/);
  assert.match(accent, /data-visible="true"[^}]+var\(--maono-accent-bright\)[^}]+opacity: 1/);
});

test('original recovery and signup placeholders remain unchanged in behavior, without fabricated routes', () => {
  for (const text of ['Esqueci minha senha', 'Ainda não tenho uma conta']) {
    assert.ok(login.includes(`<button type="button" className="maono-login-page__link-button">\n                ${text}`));
  }
  assert.doesNotMatch(login, /forgot-password|reset-password|sign-up|signup|register/);
});

test('Oxanium is self-hosted with retained license and restricted to the title', async () => {
  assert.equal(hash(await read('public/fonts/oxanium/Oxanium-Variable.ttf')), '2ce01d946e1e1ffc8d7eecfffbda8623bedd63eaf811a20488c4b69af45babb0');
  assert.match(String(await read('public/fonts/oxanium/OFL.txt')), /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(css, /src: url\("\/fonts\/oxanium\/Oxanium-Variable\.ttf"\)/);
  assert.match(css, /\.maono-login-page--redesigned h1\s*\{[^}]+font-family: "Maono Login Oxanium"/);
  assert.doesNotMatch(css, /fonts\.googleapis|fonts\.gstatic/);
});

test('readable responsive controls grow with text and scope overrides only to login', () => {
  assert.match(css, /width: min\(100%, 500px\)/);
  assert.match(css, /min-height: 58px/);
  assert.match(css, /@media \(max-width: 768px\)/);
  assert.match(css, /--login-height: var\(--maono-app-viewport-height, 100vh\)/);
  assert.match(css, /--login-trim: clamp\([^;]*var\(--login-height\)/);
  assert.doesNotMatch(css, /(?:overflow-y:\s*hidden|zoom:|transform:\s*scale\()/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(css, /--maono-density-\w+\s*:/);
});
