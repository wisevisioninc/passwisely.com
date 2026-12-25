#!/usr/bin/env python3
"""Cross-check independent oracles and optionally grade two saved answers offline."""
import argparse
import json
from itertools import combinations, product
from math import inf
from pathlib import Path

import judge
from verify import ROOT, load_references, owner, read

PALINDROMES = 'maximum-number-of-non-overlapping-palindrome-substrings'
GRAPH = 'modify-graph-edge-weights'
PAIRS = tuple(combinations(range(3), 2))
BATCH_SIZE = 512


def count_palindromes(s, k):
    # Exhaust all skip/take choices without the reference's prefix or palindrome tables.
    if len(s) < k:
        return 0
    best = count_palindromes(s[1:], k)
    for end in range(k, len(s) + 1):
        word = s[:end]
        if word == word[::-1]:
            best = max(best, 1 + count_palindromes(s[end:], k))
    return best


def short_strings():
    for n in range(1, 7):
        for letters in product('abc', repeat=n):
            s = ''.join(letters)
            for k in range(1, n + 1):
                yield [s, k], count_palindromes(s, k)


def triangles():
    def edges(weights):
        return [[a, b, w] for (a, b), w in zip(PAIRS, weights) if w]

    # Zero denotes a missing edge. Any two distinct edges connect all three nodes.
    for weights in product((0, -1, 1, 4), repeat=3):
        if weights.count(0) > 1:
            continue
        for target in range(1, 7):
            witness = []
            # Any weight above target can be replaced by target+1 without
            # creating or destroying a path of length <= target.
            for values in product(range(1, target + 2), repeat=weights.count(-1)):
                replacements = iter(values)
                assigned = [next(replacements) if w == -1 else w for w in weights]
                ab, ac, bc = (w or inf for w in assigned)
                if min(ac, ab + bc) == target:
                    witness = edges(assigned)
                    break
            yield [3, edges(weights), 0, 2, target], witness


def checked_suites():
    modules = load_references()
    suites = {}
    for name, slug, pairs, size in [
        ('palindromes', PALINDROMES, short_strings(), 6015),
        ('length2000', PALINDROMES, [(['a' * 2000, 2], 1000)], 1),
        ('triangles', GRAPH, triangles(), 324),
    ]:
        cases = []
        for i, (args, expected) in enumerate(pairs):
            module, actual = owner(modules, slug, args)
            # Both sources must agree on feasibility and produce valid
            # witnesses, though the edge weights need not match.
            if not (module.validate(slug, args, actual, expected)
                    and module.validate(slug, args, expected, actual)):
                raise ValueError(f'oracle disagreement on {name}-{i}')
            cases.append({'name': f'{name}-{i}', 'args': args, 'expected': expected})
        if len(cases) != size:
            raise ValueError(f'wrong case count for {name}')
        suites[name] = (slug, cases)
    return suites


def load_answers(folder):
    answers = {}
    for path in sorted(folder.glob('*.answer.json')):
        record = read(path)
        if not isinstance(record, dict):
            raise ValueError(f'invalid answer record in {path.name}')
        slug = record['slug']
        if slug not in (PALINDROMES, GRAPH):
            continue
        if slug in answers:
            raise ValueError(f'duplicate answer for {slug}')
        answer = judge.complete_answer(record)
        if not answer:
            raise ValueError(f'incomplete answer for {slug}')
        answers[slug] = answer
    missing = {PALINDROMES, GRAPH} - answers.keys()
    if missing:
        raise ValueError('missing answer for ' + ', '.join(sorted(missing)))
    return answers


def grade(slug, cases, answer):
    fixture = read(ROOT / 'cases' / (slug + '.json'))
    result = {'status': 'passed', 'passed': 0, 'total': len(cases), 'failures': []}
    for start in range(0, len(cases), BATCH_SIZE):
        batch = cases[start:start + BATCH_SIZE]
        verdict = judge.evaluate({**fixture, 'cases': batch}, answer)
        checks = verdict.get('cases', [])
        if [c['name'] for c in checks] != [c['name'] for c in batch]:
            result.update(status='failed' if verdict.get('status') == 'failed' else 'unverified',
                          reason=verdict.get('reason', 'missing or misordered sandbox results'))
            break
        result['passed'] += verdict['passed']
        if verdict['status'] != 'passed' or verdict['passed'] != len(batch):
            result['status'] = 'failed'
            for case, check in zip(batch, checks):
                if not check['passed'] and len(result['failures']) < 3:
                    result['failures'].append({'name': case['name'], 'args': case['args']})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--self-check', action='store_true', help='check references only')
    mode.add_argument('--results', type=Path, help='one text or screenshot answer directory')
    parser.add_argument('--allow-execution', action='store_true', help='allow saved code inside the Mac sandbox')
    args = parser.parse_args()
    if args.allow_execution != bool(args.results):
        parser.error('--results and --allow-execution must be supplied together')
    try:
        answers = load_answers(args.results) if args.results else None
        suites = checked_suites()
        report = {'status': 'passed', 'oracleChecks': {n: len(cases) for n, (_, cases) in suites.items()}}
        if answers:
            report['sandbox'] = {n: grade(slug, cases, answers[slug]) for n, (slug, cases) in suites.items()}
            if any(r['status'] != 'passed' for r in report['sandbox'].values()):
                report['status'] = 'failed'
    except (OSError, KeyError, TypeError, ValueError) as exc:
        report = {'status': 'failed', 'reason': str(exc)}
    print(json.dumps(report, indent=2))
    return int(report['status'] != 'passed')


if __name__ == '__main__':
    raise SystemExit(main())
