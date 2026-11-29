const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { defineSecret } = require('firebase-functions/params');
const { onRequest } = require('firebase-functions/v2/https');

initializeApp();
const db = getFirestore();
const verifyToken = defineSecret('WHATSAPP_VERIFY_TOKEN');
const appSecret = defineSecret('META_APP_SECRET');

function matches(actual, expected) {
  if (typeof actual !== 'string' || !expected) return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function receiveMessages(entry, value) {
  const phoneId = value?.metadata?.phone_number_id;
  if (typeof phoneId !== 'string' || !/^\d+$/.test(phoneId)) return;
  if (!Array.isArray(value.messages) || !value.messages.length) return;

  const route = (await db.collection('whatsappNumbers').doc(phoneId).get()).data();
  if (!route?.uid || route.wabaId !== entry.id) return;

  for (const message of value.messages) {
    if (typeof message?.from !== 'string' || !/^\d+$/.test(message.from)) continue;
    if (typeof message.id !== 'string' || !message.id) continue;
    const seconds = Number(message.timestamp);
    if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 253402300799) continue;

    const sentAt = Timestamp.fromMillis(seconds * 1000);
    const text = typeof message.text?.body === 'string' ? message.text.body : '';
    const type = typeof message.type === 'string' ? message.type : 'unknown';
    const contact = Array.isArray(value.contacts)
      ? value.contacts.find((item) => item?.wa_id === message.from)
      : undefined;
    const name = typeof contact?.profile?.name === 'string' ? contact.profile.name : '';
    const conversation = db.collection('whatsappInboxes').doc(route.uid)
      .collection('conversations').doc(`${phoneId}_${message.from}`);
    const id = createHash('sha256').update(message.id).digest('hex');
    const ref = conversation.collection('messages').doc(id);

    await db.runTransaction(async (transaction) => {
      if ((await transaction.get(ref)).exists) return;
      const previous = (await transaction.get(conversation)).data();
      transaction.create(ref, { text, type, sentAt });
      if (!previous || previous.latestAt.toMillis() <= sentAt.toMillis()) {
        transaction.set(conversation, {
          phone: message.from,
          name: name || previous?.name || '',
          latestAt: sentAt,
          latestText: text,
        }, { merge: true });
      }
    });
  }
}

exports.whatsappWebhook = onRequest({
  region: 'europe-west1',
  secrets: [verifyToken, appSecret],
}, async (req, res) => {
  if (req.method === 'GET') {
    const challenge = req.query['hub.challenge'];
    if (req.query['hub.mode'] === 'subscribe' && typeof challenge === 'string'
      && matches(req.query['hub.verify_token'], verifyToken.value())) {
      res.type('text/plain').send(challenge);
    } else {
      res.sendStatus(403);
    }
    return;
  }
  if (req.method !== 'POST') {
    res.set('Allow', 'GET, POST').sendStatus(405);
    return;
  }

  const secret = appSecret.value();
  if (!secret || !Buffer.isBuffer(req.rawBody)) {
    res.sendStatus(503);
    return;
  }
  const signature = createHmac('sha256', secret).update(req.rawBody).digest('hex');
  if (!matches(req.get('X-Hub-Signature-256'), `sha256=${signature}`)) {
    res.sendStatus(401);
    return;
  }

  try {
    if (req.body?.object === 'whatsapp_business_account' && Array.isArray(req.body.entry)) {
      for (const entry of req.body.entry) {
        if (!Array.isArray(entry?.changes)) continue;
        for (const change of entry.changes) {
          if (change?.field === 'messages') await receiveMessages(entry, change.value);
        }
      }
    }
    res.sendStatus(200);
  } catch (error) {
    console.error('WhatsApp message storage failed', { code: error?.code });
    res.sendStatus(500);
  }
});
