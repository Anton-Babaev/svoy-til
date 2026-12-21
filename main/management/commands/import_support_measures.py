# -*- coding: utf-8 -*-
"""
Импорт справочника «Меры поддержки» (89 регионов + федеральные меры) из Markdown.

Каждый раздел `## ...` регионального файла становится отдельной мерой поддержки.
Разделы «Федеральные меры» (они дублируются в каждом региональном файле) и
«Источники» пропускаются: федеральные меры импортируются один раз из
файла 00_Федеральные меры.md.

Пример:
    python manage.py import_support_measures --clear
    python manage.py import_support_measures --source "D:\\...\\Меры поддержки" --clear
"""
import os
import re
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from main.models import SupportMeasure, SupportReference
from main.regions import REGION_CHOICES

FEDERAL_FILE = '00_Федеральные меры.md'

ALIASES = {
    'Москва': 'moscow',
    'Санкт-Петербург': 'spb',
    'Севастополь': 'sevastopol',
}

# Порядок важен: сначала более специфичные правила.
CATEGORY_RULES = (
    (('региональные выплаты',), 'finance'),
    (('социальный контракт',), 'employment'),
    (('госуслуги',), 'other'),
    (('социальный фонд',), 'social'),
    (('защитники отечества',), 'social'),
    (('негосударственные фонды',), 'social'),
    (('трудоустройств',), 'employment'),
    (('бизнес', 'предпринимател', 'мсп', 'инноваци', 'вэб'), 'employment'),
    (('обучени', 'кадровые', 'переподготовк'), 'education'),
    (('отдых', 'санатор', 'реабилитац', 'медицин', 'здравоохран'), 'medical'),
    (('аренд', 'земл', 'жиль', 'недвижим'), 'housing'),
    (('транспорт',), 'transport'),
    (('налог',), 'taxes'),
    (('юридическ', 'правов'), 'legal'),
)


def detect_category(heading):
    h = heading.lower().strip()
    for needles, code in CATEGORY_RULES:
        if any(n in h for n in needles):
            return code
    return 'other'


def should_skip(heading):
    h = heading.strip().lower()
    return h == 'источники' or h.startswith('федеральные меры')


def split_sections(text):
    """Делит Markdown на разделы по строкам `## ...`."""
    sections = []
    current = None
    for line in text.splitlines():
        m = re.match(r'^##\s+(.+?)\s*$', line)
        if m:
            if current is not None:
                sections.append(current)
            current = {'heading': m.group(1).strip(), 'lines': []}
        elif current is not None:
            current['lines'].append(line)
    if current is not None:
        sections.append(current)
    for s in sections:
        s['body'] = '\n'.join(s['lines']).strip()
    return sections


class Command(BaseCommand):
    help = 'Импортирует справочник мер поддержки (89 регионов) из Markdown-файлов.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--source', default=None,
            help='Папка со справочником «Меры поддержки» '
                 '(по умолчанию SUPPORT_MEASURES_DIR или ../Меры поддержки от BASE_DIR)'
        )
        parser.add_argument(
            '--clear', action='store_true',
            help='Удалить все существующие меры поддержки перед импортом'
        )

    def handle(self, *args, **options):
        source = options.get('source')
        if not source:
            source = os.environ.get('SUPPORT_MEASURES_DIR') or str(
                Path(settings.BASE_DIR).parent / 'Меры поддержки'
            )
        source_path = Path(source)
        if not source_path.is_dir():
            raise CommandError(f'Папка не найдена: {source_path}')

        federal_path = source_path / FEDERAL_FILE
        if not federal_path.exists():
            raise CommandError(f'Не найден файл федеральных мер: {federal_path}')

        name_to_code = {name: code for code, name in REGION_CHOICES}
        folder_to_code = {}
        for folder in sorted(p for p in source_path.iterdir() if p.is_dir()):
            code = name_to_code.get(folder.name) or ALIASES.get(folder.name)
            if not code:
                self.stderr.write(f'  пропущена папка (регион не найден): {folder.name}')
                continue
            folder_to_code[folder.name] = code

        if len(folder_to_code) != 89:
            self.stderr.write(
                f'  внимание: найдено папок регионов {len(folder_to_code)} из 89'
            )

        records = []
        references = []
        skipped = 0
        other_headings = {}

        # Федеральные меры — один раз.
        fed_text = federal_path.read_text(encoding='utf-8')
        references.append(('', 'Федеральные меры поддержки', fed_text))
        for sec in split_sections(fed_text):
            if not sec['body'] or should_skip(sec['heading']):
                skipped += 1
                continue
            cat = detect_category(sec['heading'])
            if cat == 'other':
                other_headings[sec['heading']] = other_headings.get(sec['heading'], 0) + 1
            records.append({
                'title': sec['heading'][:200],
                'description': sec['body'],
                'region': '',
                'category': cat,
            })

        # Региональные меры.
        for folder_name, code in folder_to_code.items():
            region_file = source_path / folder_name / 'Меры поддержки.md'
            if not region_file.exists():
                self.stderr.write(f'  нет файла: {region_file}')
                continue
            text = region_file.read_text(encoding='utf-8')
            references.append((code, f'Справочник мер поддержки — {folder_name}', text))
            for sec in split_sections(text):
                if not sec['body'] or should_skip(sec['heading']):
                    skipped += 1
                    continue
                cat = detect_category(sec['heading'])
                if cat == 'other':
                    other_headings[sec['heading']] = other_headings.get(sec['heading'], 0) + 1
                title = f"{sec['heading']} — {folder_name}"
                records.append({
                    'title': title[:200],
                    'description': sec['body'],
                    'region': code,
                    'category': cat,
                })

        with transaction.atomic():
            if options['clear']:
                deleted, _ = SupportMeasure.objects.all().delete()
                self.stdout.write(f'Удалено существующих записей: {deleted}')

            created = 0
            updated = 0
            for rec in records:
                existing = SupportMeasure.objects.filter(
                    title=rec['title'], region=rec['region']
                ).first()
                if existing:
                    existing.description = rec['description']
                    existing.category = rec['category']
                    existing.save(update_fields=['description', 'category'])
                    updated += 1
                else:
                    SupportMeasure.objects.create(**rec)
                    created += 1

            # Полные исходные тексты справочников (для показа на сайте и скачивания).
            for code, title, content in references:
                SupportReference.objects.update_or_create(
                    region=code,
                    defaults={'title': title, 'content': content},
                )

        by_cat = {}
        by_region = {}
        for rec in records:
            by_cat[rec['category']] = by_cat.get(rec['category'], 0) + 1
            if rec['region']:
                by_region[rec['region']] = by_region.get(rec['region'], 0) + 1

        self.stdout.write(self.style.SUCCESS(
            f'Импорт завершён: создано {created}, обновлено {updated}, '
            f'пропущено разделов {skipped}.'
        ))
        self.stdout.write(f'Всего записей: {len(records)} (федеральных: {len(records) - sum(by_region.values())})')
        self.stdout.write(f'Регионов с мерами: {len(by_region)} из 89')
        self.stdout.write(
            f'Сохранено справочников регионов: {len(references)} '
            f'(из них федеральных: 1)'
        )
        self.stdout.write('По категориям: ' + ', '.join(
            f'{k}={v}' for k, v in sorted(by_cat.items())
        ))
        if other_headings:
            self.stdout.write('Разделы, попавшие в «Другое»:')
            for h, n in sorted(other_headings.items()):
                self.stdout.write(f'  {n} x {h}')
