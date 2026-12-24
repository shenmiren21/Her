"""Small, local lexical ranking over one contact's confirmed notes and source messages."""
import re
from collections import Counter


def terms(text):
    out = set()
    for token in re.findall(r'[\u3400-\u9fff]+|[a-z0-9_]+', text.casefold()):
        if token.isascii() or len(token) == 1:
            out.add(token)
        else:
            out.update(token[i:i+2] for i in range(len(token) - 1))
    return out


def _weighted_matches(query, texts):
    matches = [terms(text) & query for text in texts]
    frequency = Counter(word for words in matches for word in words)
    scores = [sum(1 / frequency[word] for word in sorted(words)) for words in matches]
    return scores


def relevant(text, notes):
    if len(notes) <= 4:
        return notes
    query = terms(text)
    scores = _weighted_matches(query, [note['text'] for note in notes])
    # Rare overlaps weigh more. Stable sort retains newest-first for ties or no match.
    best = sorted(range(len(notes)), key=scores.__getitem__, reverse=True)[:4]
    return [notes[i] for i in sorted(best)]


def relevant_messages(text, messages, limit=12):
    """Select up to limit messages, returned in their original chronological order."""
    if len(messages) <= limit:
        return list(messages)
    query = terms(text)
    if not query:
        return list(messages[-limit:])
    scores = _weighted_matches(query, [message['content'] for message in messages])
    if not any(scores):
        return list(messages[-limit:])
    # Prefer higher overlap; on ties choose the more recent message.
    best = sorted(range(len(messages)), key=lambda i: (scores[i], i), reverse=True)[:limit]
    return [messages[i] for i in sorted(best)]
