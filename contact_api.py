from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Path, Query, Request
from pydantic import BaseModel, Field, StrictBool, StringConstraints

router = APIRouter(prefix='/api/contacts')
RecordId = Annotated[int, Path(gt=0, le=2**63-1)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
Alias = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
Relation = Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)]
Notes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
SourceTitle = Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)]
SourceText = Annotated[str, StringConstraints(min_length=1, max_length=500000)]


class Contact(BaseModel):
    name: Name
    aliases: list[Alias] = Field(default_factory=list, max_length=20)
    relation: Relation = ''
    notes: Notes = ''


class ContactUpdate(BaseModel):
    name: Name | None = None
    aliases: list[Alias] | None = Field(default=None, max_length=20)
    relation: Relation | None = None
    notes: Notes | None = None
    revision: int | None = Field(default=None, ge=0, le=2**63-1)


class Memory(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    confirmed: StrictBool


class Feedback(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class ChatSourceCreate(BaseModel):
    kind: Literal['chat'] = 'chat'
    title: SourceTitle = ''
    text: SourceText


class ChatSourceUpdate(BaseModel):
    title: SourceTitle | None = None
    text: SourceText | None = None


@router.get('')
async def contacts(request: Request):
    return await request.app.state.session.db(request.app.state.session.store.contacts)


@router.post('')
async def create(request: Request, data: Contact):
    session = request.app.state.session
    return await session.db(
        session.store.create_contact, data.name,
        aliases=data.aliases, relation=data.relation, notes=data.notes,
    )


@router.get('/{cid}/bundle')
async def contact_bundle(request: Request, cid: RecordId):
    session = request.app.state.session
    return await session.db(session.store.contact_bundle, cid)


@router.get('/{cid}')
async def contact_detail(request: Request, cid: RecordId):
    session = request.app.state.session
    return await session.db(session.store.contact, cid)


@router.patch('/{cid}')
async def update_contact(request: Request, cid: RecordId, data: ContactUpdate):
    session = request.app.state.session
    changes = {}
    for name in ('name', 'aliases', 'relation', 'notes'):
        if name in data.model_fields_set:
            value = getattr(data, name)
            if value is None:
                raise HTTPException(422, f'字段 {name} 不能为 null。')
            changes[name] = value
    if not changes:
        raise HTTPException(422, '没有需要更新的字段。')
    return await session.db(
        session.store.update_contact, cid,
        expected_revision=data.revision, **changes,
    )


@router.get('/{cid}/sources')
async def sources(request: Request, cid: RecordId):
    session = request.app.state.session
    return await session.db(session.store.sources, cid)


@router.post('/{cid}/sources')
async def import_source(request: Request, cid: RecordId, data: ChatSourceCreate):
    session = request.app.state.session
    if not data.text.strip():
        raise HTTPException(422, '聊天记录不能为空。')
    return await session.db(
        session.store.import_source, cid, data.kind, data.title, data.text,
    )


@router.get('/{cid}/sources/{sid}')
async def source_detail(request: Request, cid: RecordId, sid: RecordId):
    session = request.app.state.session
    return await session.db(session.store.source, cid, sid)


@router.put('/{cid}/sources/{sid}')
async def update_source(request: Request, cid: RecordId, sid: RecordId, data: ChatSourceUpdate):
    session = request.app.state.session
    changes = {}
    if 'title' in data.model_fields_set:
        if data.title is None:
            raise HTTPException(422, '标题不能为 null。')
        changes['title'] = data.title
    if 'text' in data.model_fields_set:
        if data.text is None or not data.text.strip():
            raise HTTPException(422, '聊天记录不能为空。')
        changes['raw_text'] = data.text
    if not changes:
        raise HTTPException(422, '没有需要更新的字段。')
    return await session.db(session.store.update_source, cid, sid, **changes)


@router.delete('/{cid}/sources/{sid}')
async def delete_source(request: Request, cid: RecordId, sid: RecordId):
    session = request.app.state.session
    return await session.db(session.store.delete_source, cid, sid)


@router.get('/{cid}/sources/{sid}/messages')
async def source_messages(
    request: Request, cid: RecordId, sid: RecordId,
    limit: int = Query(100, ge=1, le=1000),
    before_id: int | None = Query(None, ge=1),
):
    session = request.app.state.session
    return await session.db(session.store.source_messages, cid, sid, limit, before_id)


@router.get('/{cid}/memories')
async def memories(request: Request, cid: RecordId):
    session = request.app.state.session
    return await session.db(session.store.memories, cid)


@router.post('/{cid}/memories')
async def remember(request: Request, cid: RecordId, data: Memory):
    if not data.confirmed:
        raise HTTPException(422, '请先确认这条记忆。')
    session = request.app.state.session
    return await session.db(session.store.change_memory, cid, data.text)


@router.delete('/{cid}/memories/{mid}')
async def forget(request: Request, cid: RecordId, mid: RecordId):
    session = request.app.state.session
    return await session.db(session.store.change_memory, cid, None, mid)


@router.put('/{cid}/feedback/{eid}')
async def feedback(request: Request, cid: RecordId, eid: RecordId, data: Feedback):
    session = request.app.state.session
    return await session.db(session.store.feedback, cid, eid, data.text)


@router.delete('/{cid}/feedback/{eid}')
async def remove_feedback(request: Request, cid: RecordId, eid: RecordId):
    session = request.app.state.session
    return await session.db(session.store.feedback, cid, eid, None)


def contact_insights(store, cid):
    """Derive only from current sources. Never persist unconfirmed inferences."""
    from chat_import import THEM_LABELS
    import re

    rules = [
        ('偏好与边界', re.compile('过敏|不吃|不喝|喜欢|讨厌|不希望|别再|不想要')),
        ('个人资料', re.compile('生日|我住在|我在.{1,12}工作|我的家乡|我是.{1,10}人$')),
        ('约定', re.compile('见面|约好|一起去|碰面|等你|接你')),
    ]
    with store._snapshot() as db:
        db.execute('BEGIN')
        person = store._contact_row(db, cid)
        names = THEM_LABELS | {s.strip().casefold() for s in [person['name'], *person['aliases']]}
        saved = {m['text'] for m in store._memories(db, cid)}
        months, candidates = {}, {}
        total = uncertain = 0
        rows = db.execute("""
            SELECT source_id,ordinal,speaker,sender,sent_at,content
            FROM source_messages WHERE contact_id=? ORDER BY id DESC
        """, (cid,))
        for row in rows:
            total += 1
            side = row['sender']
            if side == 'unknown' or (side == 'them' and row['speaker'].strip().casefold() not in names):
                uncertain += 1
                continue
            month = row['sent_at'][:7] or '日期未知'
            counts = months.setdefault(month, {'me': 0, 'them': 0})
            counts[side] += 1
            if side != 'them' or len(candidates) >= 60:
                continue
            text = row['content'].strip()
            if not text or len(text) > 460 or text in candidates or text.endswith(('?', '？')):
                continue
            memory = '对方曾说「' + text + '」'
            if memory in saved or text in saved:
                continue
            for label, pattern in rules:
                if pattern.search(text):
                    candidates[text] = dict(category=label, text=memory, date=row['sent_at'],
                                            source=row['source_id'], ordinal=row['ordinal'])
                    break
        return dict(contact_id=cid, total=total, uncertain=uncertain,
                    months=dict(sorted(months.items())), candidates=list(candidates.values()))


@router.get('/{cid}/insights')
async def insights(request: Request, cid: RecordId):
    session = request.app.state.session
    return await session.db(contact_insights, session.store, cid)
