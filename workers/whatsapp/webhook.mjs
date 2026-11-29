const encoder = new TextEncoder();

function matches(left, right) {
  if (!right || left?.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < right.length; i++) {
    difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return difference === 0;
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) =>
    byte.toString(16).padStart(2, '0')).join('');
}

async function firebaseToken(env) {
  const url = new URL('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword');
  url.searchParams.set('key', env.FIREBASE_API_KEY);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: env.FIREBASE_WORKER_EMAIL,
      password: env.FIREBASE_WORKER_PASSWORD,
      returnSecureToken: true,
    }),
  });
  if (!response.ok) throw new Error('Firebase authentication failed');
  return (await response.json()).idToken;
}

const string = (stringValue) => ({ stringValue });
const timestamp = (timestampValue) => ({ timestampValue });

async function saveMessage(env, token, message, contact) {
  const root = `projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const endpoint = `https://firestore.googleapis.com/v1/${root}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const conversation = `whatsappInboxes/${env.IMOVIO_UID}/conversations/${env.META_PHONE_ID}_${message.from}`;
  const id = hex(await crypto.subtle.digest('SHA-256', encoder.encode(message.id)));
  const messagePath = `${conversation}/messages/${id}`;
  const sentAt = new Date(Number(message.timestamp) * 1000).toISOString();
  const text = typeof message.text?.body === 'string' ? message.text.body : '';
  const type = typeof message.type === 'string' ? message.type : 'unknown';

  for (let attempt = 0; attempt < 4; attempt++) {
    const [priorMessage, previous] = await Promise.all([
      fetch(`${endpoint}/${messagePath}`, { headers }),
      fetch(`${endpoint}/${conversation}`, { headers }),
    ]);
    if (priorMessage.ok) return;
    if (priorMessage.status !== 404 || (!previous.ok && previous.status !== 404)) {
      throw new Error('Firestore read failed');
    }
    const current = previous.ok ? await previous.json() : null;
    const writes = [{
      update: {
        name: `${root}/${messagePath}`,
        fields: { text: string(text), type: string(type), sentAt: timestamp(sentAt) },
      },
      currentDocument: { exists: false },
    }];
    if (!current || Date.parse(current.fields?.latestAt?.timestampValue) <= Date.parse(sentAt)) {
      writes.push({
        update: {
          name: `${root}/${conversation}`,
          fields: {
            phone: string(message.from),
            name: string(contact || current?.fields?.name?.stringValue || ''),
            latestAt: timestamp(sentAt),
            latestText: string(text),
          },
        },
        currentDocument: current ? { updateTime: current.updateTime } : { exists: false },
      });
    }
    const result = await fetch(`${endpoint}:commit`, {
      method: 'POST', headers, body: JSON.stringify({ writes }),
    });
    if (result.ok) return;
    const status = (await result.json()).error?.status;
    if (!['ALREADY_EXISTS', 'ABORTED', 'FAILED_PRECONDITION'].includes(status)) {
      throw new Error('Firestore write failed');
    }
  }
  throw new Error('Firestore write could not be completed after retries');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/whatsapp') return new Response(null, { status: 404 });
    if (request.method === 'GET') {
      const query = url.searchParams;
      const challenge = query.get('hub.challenge');
      if (query.get('hub.mode') === 'subscribe' && challenge &&
        matches(query.get('hub.verify_token'), env.WHATSAPP_VERIFY_TOKEN)) {
        return new Response(challenge);
      }
      return new Response(null, { status: 403 });
    }
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
    }
    if (!env.META_APP_SECRET) return new Response(null, { status: 503 });
    const raw = await request.arrayBuffer();
    const key = await crypto.subtle.importKey(
      'raw', encoder.encode(env.META_APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = hex(await crypto.subtle.sign('HMAC', key, raw));
    if (!matches(request.headers.get('X-Hub-Signature-256'), `sha256=${signature}`)) {
      return new Response(null, { status: 401 });
    }

    try {
      const payload = JSON.parse(new TextDecoder().decode(raw));
      let token;
      if (payload.object === 'whatsapp_business_account' && Array.isArray(payload.entry)) {
        for (const entry of payload.entry) {
          if (!env.META_WABA_ID || entry?.id !== env.META_WABA_ID ||
            !Array.isArray(entry.changes)) continue;
          for (const change of entry.changes) {
            const value = change?.value;
            if (change?.field !== 'messages' || !env.META_PHONE_ID ||
              value?.metadata?.phone_number_id !== env.META_PHONE_ID ||
              !Array.isArray(value.messages)) continue;

            for (const message of value.messages) {
              if (typeof message?.from !== 'string' || !/^\d+$/.test(message.from) ||
                typeof message.id !== 'string' || !message.id ||
                !/^\d{1,12}$/.test(message.timestamp) ||
                Number(message.timestamp) < 1 || Number(message.timestamp) > 253402300799) continue;
              const contact = Array.isArray(value.contacts)
                ? value.contacts.find((item) => item?.wa_id === message.from)?.profile?.name
                : undefined;
              token ??= await firebaseToken(env);
              await saveMessage(env, token, message, typeof contact === 'string' ? contact : '');
            }
          }
        }
      }
      return new Response('OK');
    } catch {
      return new Response(null, { status: 500 });
    }
  },
};
