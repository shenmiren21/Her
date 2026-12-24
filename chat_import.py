"""Parse pasted chat logs into normalized messages without discarding the raw text.

HistoryStore always stores the original text once. This parser is intentionally
conservative: ambiguous lines become continuation text or unknown-sender records.
"""
import re
from datetime import datetime

ME_LABELS = {'我', '本人', '自己', 'me', 'myself', 'i'}
THEM_LABELS = {'对方', '他', '她', 'ta', 'them', 'you', '联系人', '朋友'}
BAD_SPEAKERS = {'http', 'https'}

_TIMESTAMP = re.compile(
    r'^\s*\[?(?P<date>\d{4}[-/]\d{1,2}[-/]\d{1,2})'
    r'(?:[ T]+(?P<time>\d{1,2}:\d{2}(?::\d{2})?))?\]?\s*(?P<rest>.*)$'
)
_SPEAKER = re.compile(r'^(?P<speaker>[^:：\r\n]{1,24})[:：]\s*(?P<content>.*)$')


def _timestamp(match):
    raw_date = match.group('date').replace('/', '-')
    raw_time = match.group('time') or ''
    try:
        parsed = datetime.strptime(raw_date, '%Y-%m-%d')
        if raw_time:
            fmt = '%H:%M:%S' if raw_time.count(':') == 2 else '%H:%M'
            parsed_time = datetime.strptime(raw_time, fmt)
            return parsed.strftime('%Y-%m-%d') + ' ' + parsed_time.strftime(fmt)
        return parsed.strftime('%Y-%m-%d')
    except ValueError:
        return None


def _split_time(line):
    match = _TIMESTAMP.match(line)
    if not match:
        return None, line
    stamp = _timestamp(match)
    if stamp is None:
        return None, line
    return stamp, match.group('rest').strip()


def _split_speaker(rest):
    match = _SPEAKER.match(rest)
    if not match:
        return '', rest
    speaker = match.group('speaker').strip()
    content = match.group('content').strip()
    if (
        not speaker
        or len(speaker) > 24
        or speaker.casefold() in BAD_SPEAKERS
        or any(ch in speaker for ch in '。！？，,；;[]()（）<>')
    ):
        return '', rest
    return speaker, content


def _sender(speaker, contact_name='', aliases=()):
    key = speaker.strip().casefold()
    if not key:
        return 'unknown'
    if key in ME_LABELS:
        return 'me'
    names = {contact_name.strip().casefold()} | {a.strip().casefold() for a in aliases}
    if key in THEM_LABELS or key in names:
        return 'them'
    # This is a one-to-one contact archive: any other named speaker belongs to
    # the contact side. The original speaker label is retained for inspection.
    return 'them'


def parse_chat(text, contact_name='', aliases=()):
    """Return normalized messages from a pasted chat log.

    Supported examples include:
      2026-11-01 20:15 我：你好
      [2026/11/01 20:15:30] 对方: 在吗
      我：没有时间戳也可以
    Lines without a speaker continue the previous message.
    """
    messages = []
    pending_time = ''
    normalized = text.replace('\r\n', '\n').replace('\r', '\n')
    for index, raw_line in enumerate(normalized.split('\n')):
        if index == 0:
            raw_line = raw_line.removeprefix('\ufeff')
        line = raw_line.strip()
        if not line:
            continue
        stamp, rest = _split_time(line)
        if stamp is not None:
            if not rest:
                pending_time = stamp
                continue
            speaker, content = _split_speaker(rest)
            if speaker:
                messages.append({
                    'ordinal': len(messages) + 1,
                    'speaker': speaker,
                    'sender': _sender(speaker, contact_name, aliases),
                    'sent_at': stamp,
                    'content': content,
                })
            else:
                messages.append({
                    'ordinal': len(messages) + 1,
                    'speaker': '',
                    'sender': 'unknown',
                    'sent_at': stamp,
                    'content': rest,
                })
            pending_time = ''
            continue

        speaker, content = _split_speaker(line)
        if speaker:
            messages.append({
                'ordinal': len(messages) + 1,
                'speaker': speaker,
                'sender': _sender(speaker, contact_name, aliases),
                'sent_at': pending_time,
                'content': content,
            })
            pending_time = ''
        elif messages:
            messages[-1]['content'] += '\n' + line
            pending_time = ''
        else:
            messages.append({
                'ordinal': 1,
                'speaker': '',
                'sender': 'unknown',
                'sent_at': pending_time,
                'content': line,
            })
            pending_time = ''
    return messages


def is_chat_log(text, contact_name='', aliases=()):
    """Conservatively detect pasted chat dialogue versus an ordinary question."""
    messages = parse_chat(text, contact_name, aliases)
    speaker_lines = sum(bool(item['speaker']) for item in messages)
    timestamped = sum(bool(item['sent_at']) for item in messages)
    if len(messages) < 2:
        return bool(speaker_lines and timestamped)
    return speaker_lines >= 2 or (speaker_lines >= 1 and timestamped >= 1) or timestamped >= 2
