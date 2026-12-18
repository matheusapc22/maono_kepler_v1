// Offline only. All sensitive identifiers stay in memory except numeric scope IDs.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getPreviewFileNameFromConfigFile, getRevisionedPreviewFileNameFromConfigFile, joinDropboxPath,
} from '../../functions/_lib/dropbox.js';
import { parseMapConfigStorageRef, resolveMapConfigStorageFileName } from '../../functions/_lib/map-config-storage-ref.js';
import { previewArtifactFileName } from '../../functions/_lib/project-preview-payload.js';

const hashPattern = /^[0-9a-f]{64}$/;
const integer = value => Number.isSafeInteger(value) && value > 0;
const scope = row => row.org + ':' + row.project;
function check(condition) {
  if (!condition) throw new Error('Invalid or incomplete storage inventory');
}
function key(path) {
  check(typeof path === 'string' && path.startsWith('/') && !/\\|[\u0000-\u001f]|\/\/|\/\.{1,2}(?:\/|$)/.test(path));
  return path.normalize('NFC').toLowerCase();
}

// Only pinned digests in the D1 export can consume this private index. Omit
// inline fragments and any other fields containing user data from the result.
export function manifestLinks(bytes) {
  check(bytes.length <= 64 * 1024);
  const manifest = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  check(manifest.format === 1 && Array.isArray(manifest.parts) && manifest.parts.length > 0);
  const links = [];
  for (const part of manifest.parts) {
    if (typeof part === 'string') continue;
    check(typeof part?.sha256 === 'string' && hashPattern.test(part.sha256));
    links.push(part.sha256);
  }
  return { [createHash('sha256').update(bytes).digest('hex')]:links };
}

function readInput(file, index) {
  if (index === 2 && lstatSync(file).isDirectory()) {
    const links = Object.create(null);
    for (const name of readdirSync(file)) {
      if (!name.endsWith('.parts-v1')) continue;
      const path = resolve(file,name);
      const stat = lstatSync(path);
      check(stat.isFile() && stat.size <= 64 * 1024);
      Object.assign(links,manifestLinks(readFileSync(path)));
    }
    return links;
  }
  return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}

function readD1(exported) {
  // Both individual rows and Wrangler's single SELECT envelope are accepted.
  const rows = exported?.length === 1 && exported[0].success === true ? exported[0].results : exported;
  check(Array.isArray(rows) && rows.length > 0);
  return rows.map(({record, total}) => {
    check(total === rows.length);
    const value = typeof record === 'string' ? JSON.parse(record) : record;
    check(value && (value.org === null || integer(value.org)) &&
      (value.project === null || integer(value.project)) &&
      ['project', 'revision', 'preview', 'save', 'file'].includes(value.kind));
    if (value.kind === 'preview' || value.kind === 'revision') check(integer(value.size));
    return value;
  });
}

function readPhysical(exported) {
  const pages = Array.isArray(exported) ? exported : [exported];
  const paths = new Map(), ids = new Map();
  check(pages.length > 0);
  for (const [index, page] of pages.entries()) {
    check(Array.isArray(page.entries) && page.has_more === (index < pages.length - 1));
    for (const entry of page.entries) {
      if (entry['.tag'] === 'folder') continue;
      check(entry['.tag'] === 'file' && Number.isSafeInteger(entry.size) && entry.size >= 0 &&
        typeof entry.id === 'string' && entry.id && typeof entry.rev === 'string' && entry.rev &&
        (entry.content_hash == null || (typeof entry.content_hash === 'string' && hashPattern.test(entry.content_hash))));
      const path = key(entry.path_lower ?? entry.path_display);
      const previous = paths.get(path);
      // A move/change between pages makes the snapshot ambiguous. Don't add both versions.
      check(!ids.has(entry.id) || ids.get(entry.id) === path);
      check(!previous || ['id','rev','size','content_hash'].every(field => previous[field] === entry[field]));
      ids.set(entry.id, path);
      paths.set(path, entry);
    }
  }
  return paths;
}

function track(expected, row, path, type, role, required = true, logicalId) {
  const address = key(path);
  const item = expected.get(address) ?? {
    owners:new Set(), roles:new Set(), ids:new Set(), versions:new Set(), sizes:new Set(), type, required:false,
  };
  if (type !== 'document') item.type = type;
  // The size in D1 for a segmented revision is the *reconstructed* size.
  if (required && (type === 'json' || type === 'png') && row.size) {
    item.sizes.add(row.size);
    if (row.version) item.versions.add(row.version);
  }
  item.owners.add(scope(row));
  item.roles.add(role);
  item.required ||= required;
  if (logicalId) item.ids.add(logicalId);
  expected.set(address,item);
}

// Use the production resolvers, including the immutable reference stored before
// any flag change. Count a receipt and its matching revision as one logical owner.
function expectedObjects(rows, links) {
  const projects = new Map(), expected = new Map();
  let detachedRows = 0;
  for (const p of rows.filter(row => row.kind === 'project')) {
    check(integer(p.project) && !projects.has(scope(p)));
    const holds = new Set();
    if (!p.org || !p.active || p.lifecycle !== 'ACTIVE') holds.add('inactiveOrLegacy');
    if (p.pendingChange) holds.add('changePending');
    projects.set(scope(p), {p, holds, previews:[], logicalBytes:0});
  }
  for (const row of rows) {
    if (row.kind === 'file') {
      // The organization ledger also includes logical project entries (not
      // always physical paths). A document match protects but is not required.
      track(expected,row,row.path,'document','registered',false);
      continue;
    }
    const group = projects.get(scope(row));
    if (!group) { detachedRows++; continue; }
    const {p,holds} = group;
    const current = row.kind === 'project';
    if (row.kind === 'preview') {
      if (!['READY','SUPERSEDED','FAILED_FINAL'].includes(row.status)) holds.add('uploadPending');
      const name = previewArtifactFileName({ id:row.id, organization_id:row.org, project_id:row.project,
        storage_root:row.root, storage_ref:row.ref, image_checksum:row.checksum });
      const path = joinDropboxPath(row.root,name);
      track(expected,row,path,'png',row.id === p.preview ? 'current' : 'operation',!!row.stored,row.id);
      if (row.status === 'READY') {
        track(expected,row,path,'png','ready');
        group.previews.push({row,path});
        group.logicalBytes += row.size;
      }
      continue;
    }
    if (current && !p.preview && (p.status === 'READY' || p.previewRevision != null || p.status === 'UNKNOWN')) {
      const name = p.previewRevision > 0 ? getRevisionedPreviewFileNameFromConfigFile(p.file,p.previewRevision)
        : getPreviewFileNameFromConfigFile(p.file);
      track(expected,p,joinDropboxPath(p.root,name),'png','current',p.status === 'READY' || p.previewRevision != null);
    }
    if (row.kind === 'save' && !['PUBLISHED','CONFLICT','FAILED_FINAL'].includes(row.status)) holds.add('uploadPending');
    if (row.kind === 'revision' && row.status === 'WRITING') holds.add('uploadPending');
    if (!row.ref) {
      if (current) track(expected,p,joinDropboxPath(p.root,p.file),'json','current',!!p.active);
      else check(row.kind === 'save' && !row.stored);
      continue;
    }
    const fileName = resolveMapConfigStorageFileName({
      project:{ id:p.project,organization_id:p.org,default_config_file:p.file },
      storageRef:row.ref,revision:row.revision,
    });
    const ready = row.kind === 'revision' && row.status === 'READY';
    if (ready) group.logicalBytes += row.size;
    const manifest = parseMapConfigStorageRef(row.ref).manifestHash;
    const required = current || ready || !!row.stored;
    track(expected,row,joinDropboxPath(p.root,fileName),manifest ? 'manifest' : 'json',
      current ? 'current' : 'history',required,row.ref);
    if (manifest) {
      if (!Object.hasOwn(links,manifest)) { holds.add('incompletePartIndex'); continue; }
      const parts = links[manifest];
      check(Array.isArray(parts)); // A small map with no datasets can be entirely inline.
      for (const hash of parts) {
        check(typeof hash === 'string' && hashPattern.test(hash));
        const part = '.maono-part-' + p.org + '-' + p.project + '-sha256-' + hash + '.bin';
        track(expected,p,joinDropboxPath(p.root,part),'part',current ? 'current' : 'history',required,row.ref);
      }
    }
  }
  for (const {p,holds,previews,logicalBytes} of projects.values()) {
    check(Number.isSafeInteger(logicalBytes));
    const current = previews.find(a => a.row.id === p.preview);
    if (p.preview && !current) holds.add('unresolvedPointer');
    // A second receipt can refer to the same physical image. Preserve the
    // most recent distinct historical image separately as a recovery copy.
    const fallback = previews.filter(a => a.path !== current?.path).sort((a,b) => b.row.epoch-a.row.epoch)[0];
    if (fallback) track(expected,p,fallback.path,'png','recovery');
  }
  return {projects,expected,detachedRows};
}

// Only known managed names in the project's own folder can be reviewed.
// A user-uploaded file without a match in D1 is never treated as an orphan.
function managed(path, projects) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const config = /^config\.o(\d+)\.p(\d+)\.op-[a-z0-9_-]+\.u[1-9]\d*\.(json|parts-v1)$/.exec(name);
  const png = /^\.maono-preview-(\d+)-(\d+)-(?:[a-f0-9-]{36}|sha256-[a-f0-9]{64})\.png$/.exec(name);
  const part = /^\.maono-part-(\d+)-(\d+)-sha256-[a-f0-9]{64}\.bin$/.exec(name);
  const match = config ?? png ?? part;
  if (!match) return null;
  const group = projects.get(match[1] + ':' + match[2]);
  if (!group || key(joinDropboxPath(group.p.root,name)) !== path) return null;
  return { group, type:png ? 'png' : part ? 'part' : config[3] === 'json' ? 'json' : 'manifest' };
}

function counter() { return { files:0, bytes:0 }; }
function add(count, size) {
  count.files++;
  count.bytes += size;
  check(Number.isSafeInteger(count.bytes));
}

export function storageInventory(d1, dropbox, links = {}) {
  check(links && typeof links === 'object' && !Array.isArray(links));
  const physical = readPhysical(dropbox);
  const {projects,expected,detachedRows} = expectedObjects(readD1(d1),links);
  const all = counter(), unassigned = counter();
  let missingUnassigned = 0;
  for (const group of projects.values()) {
    group.seen = new Set();
    group.review = [];
    group.report = {
      organizationId:group.p.org,projectId:group.p.project,
      physical:counter(), logicalRevisionBytes:group.logicalBytes,
      types:{png:counter(),json:counter(),manifest:counter(),part:counter(),document:counter()},
      current:counter(),recovery:counter(),otherHistoricalPng:counter(),shared:counter(),
      duplicates:counter(),withoutHash:counter(),missing:0,metadataMismatch:0,
      reviewOnly:counter(), heldUnmatched:counter(),
    };
  }
  const owner = item => item?.owners.size === 1 ? projects.get([...item.owners][0]) : undefined;
  for (const [path,item] of expected) {
    if (item.owners.size > 1) {
      for (const id of item.owners) projects.get(id)?.holds.add('ambiguousScope');
    }
    if (!item.required || physical.has(path)) continue;
    const group = owner(item);
    if (group) { group.report.missing++; group.holds.add('missingObjects'); }
    else missingUnassigned++;
  }
  for (const [path,file] of physical) {
    const {size,content_hash:hash} = file;
    add(all,size);
    const item = expected.get(path);
    const found = item ? { group:owner(item),type:item.type } : managed(path,projects);
    if (!found?.group) { add(unassigned,size); continue; }
    const {group,type} = found;
    const {seen,report,holds} = group;
    add(report.physical,size);
    add(report.types[type],size);
    if (item?.roles.has('current')) add(report.current,size);
    if (item?.roles.has('recovery')) add(report.recovery,size);
    if (item?.roles.has('ready') && !item.roles.has('current') && !item.roles.has('recovery')) {
      add(report.otherHistoricalPng,size);
    }
    if (item?.ids.size > 1) add(report.shared,size);
    if (item && ([...item.sizes].some(value => value !== size) ||
        [...item.versions].some(value => value !== file.rev))) {
      report.metadataMismatch++;
      holds.add('metadataMismatch');
    }
    if (hash) {
      const identity = [type,size,hash].join(':');
      if (seen.has(identity)) add(report.duplicates,size);
      seen.add(identity);
    } else add(report.withoutHash,size);
    if (!item) {
      if (type === 'manifest') holds.add('untrackedManifest');
      group.review.push({size,hash});
    }
  }
  const reports = [];
  for (const {report,holds,review} of projects.values()) {
    if (detachedRows || missingUnassigned) holds.add('incompleteScope');
    report.holds = [...holds].sort();
    for (const {size,hash} of review) add(holds.size || !hash ? report.heldUnmatched : report.reviewOnly,size);
    reports.push(report);
  }
  reports.sort((a,b) => a.organizationId-b.organizationId || a.projectId-b.projectId);
  return { mode:'dry-run', authorizedDeletions:0, physical:all, unassigned,
    detachedRows, missingUnassigned, projects:reports };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    check([2,3].includes(args.length) && args.every(arg => !arg.startsWith('-')));
    const inputs = args.map(readInput);
    console.log(JSON.stringify(storageInventory(...inputs),null,2));
  } catch {
    // Even a native JSON parse error can include private snippets or paths.
    console.error('Inventário incompleto ou inválido. Use inventory.mjs d1.json dropbox.json [partes.json|pasta-de-manifestos]');
    process.exitCode = 1;
  }
}
