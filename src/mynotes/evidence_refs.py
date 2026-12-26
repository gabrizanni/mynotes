"""Lossless, context-bound reference canonicalization, never prose rewriting."""
from copy import deepcopy
import re


def without_source_citations(text, valid_ids):
    """Analysis projection only: remove exact source lists, preserving code/math."""
    known=set(valid_ids)
    protected=r'`[^`]*`|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$|\$[^\n$]+\$'
    lists=r'[ \t]*[\(\[](?P<ids>[STHWK]\d+(?:\s*[,;]\s*[STHWK]\d+)*)[\)\]]'
    def replace(match):
        ids=match.groupdict().get('ids')
        return '' if ids and set(re.findall(r'[STHWK]\d+',ids))<=known else match[0]
    return re.sub(protected+'|'+lists,replace,str(text))


class EvidenceReferenceError(ValueError):
    def __init__(self, defects):
        self.defects = defects
        super().__init__('; '.join(f"{d['path']}: {d['reference']} ({d['code']})" for d in defects))


def reference_index(valid_ids):
    """Source identifiers by exact text and by unique numeric identity."""
    valid = set(valid_ids)
    index = {}
    for identifier in valid:
        match = re.fullmatch(r'([A-Z]+)([0-9]+)', identifier)
        if match:
            index.setdefault((match[1], int(match[2])), []).append(identifier)
    return valid, index


def _candidates(text, index):
    match = re.fullmatch(r'([A-Z]+)([0-9]+)', text)
    return index.get((match[1], int(match[2])), []) if match else []


def spread(value):
    """The ids one written reference stands for: an id, several in one text, or a range such as T012-T018."""
    if not isinstance(value, str):
        return [value]
    result = []
    for part in re.split(r'[\s,;]+', re.sub(r'\s*(?:-|–|—|\.{2,})\s*', '-', value.strip().upper())):
        match = re.fullmatch(r'([A-Z]+)(\d+)-(?:\1)?(\d+)', part)
        first, last = sorted((int(match[2]), int(match[3]))) if match else (0, 0)
        if match and last - first < 5000:
            result += [f'{match[1]}{number:03d}' for number in range(first, last + 1)]
        else:
            result += [reference for reference in part.split('-') if reference]  # T012-S018 names two sources.
    return result


def known_reference(value, reference):
    """The one source this reference can mean, or None."""
    valid, index = reference
    if not isinstance(value, str) or value in valid:
        return value if isinstance(value, str) else None
    candidates = _candidates(value, index)
    return candidates[0] if len(candidates) == 1 else None


def normalize_references(value, valid_ids):
    valid, index = reference_index(valid_ids)
    report, defects = [], []
    def resolve(text, path):
        if not isinstance(text, str) or text in valid:
            return text
        candidates = _candidates(text, index)
        if len(candidates) != 1:
            defects.append({'path': path, 'reference': text, 'code': 'AMBIGUOUS_REFERENCE' if candidates else 'UNKNOWN_REFERENCE',
                            'action': 'Review this reference against the original request inventory'})
            return text
        canonical = candidates[0]
        report.append({'path': path, 'original': text, 'canonical': canonical, 'reason': 'Unique numeric identity in the same source namespace'})
        return canonical
    def visit(item, field=None, path='$'):
        if isinstance(item, dict):
            return {k: visit(v, k, path + '.' + k) for k, v in item.items()}
        if isinstance(item, list):
            return [visit(v, 'evidence_id' if field == 'evidence_ids' else None, f'{path}[{i}]') for i,v in enumerate(item)]
        return resolve(item,path) if field in {'evidence_id','visual_id'} else deepcopy(item)
    result = visit(value)
    if defects:
        raise EvidenceReferenceError(defects)
    return result, report
