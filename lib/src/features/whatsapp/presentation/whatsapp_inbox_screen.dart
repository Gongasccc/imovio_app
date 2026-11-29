import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';

class WhatsAppInboxScreen extends StatelessWidget {
  const WhatsAppInboxScreen({super.key, required this.uid});

  final String uid;

  @override
  Widget build(BuildContext context) {
    final conversations = FirebaseFirestore.instance
        .collection('whatsappInboxes')
        .doc(uid)
        .collection('conversations');

    return _WhatsAppList(
      title: 'Conversas WhatsApp',
      emptyMessage: 'Ainda não há conversas.',
      query: conversations.orderBy('latestAt', descending: true).limit(100),
      tile: (document) {
        final data = document.data();
        final phone = '+${data['phone']}';
        final name = data['name'] as String? ?? '';
        final title = name.isEmpty ? phone : name;
        final preview = data['latestText'] as String? ?? '';

        return ListTile(
          leading: const Icon(Icons.chat_bubble_outline),
          title: Text(title),
          subtitle: Text(
            preview.isEmpty ? 'Mensagem sem texto' : preview,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) => _WhatsAppList(
                title: title,
                emptyMessage: 'Ainda não há mensagens.',
                query: document.reference
                    .collection('messages')
                    .orderBy('sentAt', descending: true)
                    .limit(100),
                tile: (message) {
                  final data = message.data();
                  final text = data['text'] as String? ?? '';
                  final sentAt = (data['sentAt'] as Timestamp).toDate();
                  final localizations = MaterialLocalizations.of(context);
                  return ListTile(
                    title: Text(text.isEmpty ? 'Mensagem sem texto' : text),
                    subtitle: Text(
                      '${localizations.formatShortDate(sentAt)} · '
                      '${localizations.formatTimeOfDay(TimeOfDay.fromDateTime(sentAt))}',
                    ),
                  );
                },
              ),
            ),
          ),
        );
      },
    );
  }
}

class _WhatsAppList extends StatelessWidget {
  const _WhatsAppList({
    required this.title,
    required this.emptyMessage,
    required this.query,
    required this.tile,
  });

  final String title;
  final String emptyMessage;
  final Query<Map<String, dynamic>> query;
  final Widget Function(QueryDocumentSnapshot<Map<String, dynamic>>) tile;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
        stream: query.snapshots(),
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return const Center(
              child: Text('Não foi possível carregar as mensagens.'),
            );
          }
          final documents = snapshot.data?.docs;
          if (documents == null) {
            return const Center(child: CircularProgressIndicator());
          }
          if (documents.isEmpty) {
            return Center(child: Text(emptyMessage));
          }
          return Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 720),
              child: ListView.builder(
                itemCount: documents.length,
                itemBuilder: (_, index) => tile(documents[index]),
              ),
            ),
          );
        },
      ),
    );
  }
}
