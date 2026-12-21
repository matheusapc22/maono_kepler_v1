// Maõno Lab v1. Only the Maps server selects the key, scope, URL and action.
const utf8 = new TextEncoder();
const hex = data => Array.from(new Uint8Array(data), b=>b.toString(16).padStart(2,"0")).join("");
const sha = async bytes => hex(await crypto.subtle.digest("SHA-256",bytes));
const validName = s => typeof s === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(s);

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
}

function escapePart(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
}

export function canonical(params) {
  return Array.from(params,([key,value])=>escapePart(key)+"="+escapePart(value)).sort().join("&");
}

function signingConfig(env) {
  const kid=env.LAB_AUTH_ACTIVE_KID, aud=env.LAB_AUTH_AUDIENCE;
  const keys=JSON.parse(env.LAB_AUTH_KEYS_JSON);
  if (!validName(kid) || !validName(aud) || !keys || Array.isArray(keys) ||
      typeof keys!=="object" || !Object.hasOwn(keys,kid) ||
      Object.entries(keys).some(([k,v])=>!validName(k) || typeof v!=="string" || !/^[0-9a-f]{64}$/.test(v))) {
    throw new Error("Unavailable signing configuration");
  }
  return {kid,aud,keys};
}

export function signingConfigured(env) {
  try { signingConfig(env); return true; }
  catch { return false; }
}

export async function signLabRequest(env, scope, action, method, path, query, body) {
  const {kid,aud,keys}=signingConfig(env);
  const key=await crypto.subtle.importKey("raw",Uint8Array.from(keys[kid].match(/../g),x=>parseInt(x,16)),
    {name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const iat=Math.floor(Date.now()/1000);
  const digest=await sha(utf8.encode([method,path,query,await sha(body)].join("\n")));
  const fields={v:1,kid,aud,actor:scope.actor,org:scope.org,project:scope.project,session:scope.session,
    dataset:scope.dataset,revision:scope.revision,action,iat,exp:iat+30,
    nonce:hex(crypto.getRandomValues(new Uint8Array(16))),digest};
  const payload=base64url(utf8.encode(JSON.stringify(fields)));
  const signature=await crypto.subtle.sign("HMAC",key,utf8.encode("maono-lab-v1."+payload));
  return payload+"."+hex(signature);
}
