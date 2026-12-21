from django.shortcuts import render, get_object_or_404
from django.http import HttpResponse
from django.core.paginator import Paginator
from django.db.models import Q
from django.utils import timezone
from django.views.decorators.cache import cache_page
import logging
from urllib.parse import urlencode, quote

from main.models import News, Project, SupportMeasure, SupportReference, Event, TeamMember
from main.regions import FEDERAL_DISTRICTS, CATEGORY_CHOICES, get_region_name

logger = logging.getLogger(__name__)


def home(request):
    """Главная страница"""

    context = {
        'news': News.objects.filter(is_published=True).prefetch_related('content_images')[:3],
        'projects': Project.objects.filter(is_active=True).prefetch_related('content_images')[:3],
        'support_measures': SupportMeasure.objects.all().prefetch_related('content_images')[:3],
        'upcoming_events': Event.objects.filter(
            status='published',
            start_date__gte=timezone.now()
        ).order_by('start_date').prefetch_related('content_images')[:3],
    }
    return render(request, 'main/home.html', context)


def about(request):
    """Страница "О нас" """
    return render(request, 'main/about.html')


def structure(request):
    """Страница "Структура ассоциации" """
    employees = TeamMember.objects.filter(is_published=True, member_type='employee').order_by('order', 'full_name').prefetch_related('content_images')
    partners = TeamMember.objects.filter(is_published=True, member_type='partner').order_by('order', 'full_name').prefetch_related('content_images')
    context = {
        'employees': employees,
        'partners': partners,
    }
    return render(request, 'main/structure.html', context)


def news_list(request):
    """Список всех новостей"""
    news_list = News.objects.filter(is_published=True).order_by('-published_at').prefetch_related('content_images')
    paginator = Paginator(news_list, 6)
    page_number = request.GET.get('page')
    news = paginator.get_page(page_number)
    return render(request, 'main/news_list.html', {'news': news})


def news_detail(request, news_id):
    """Детальная страница новости"""
    news = get_object_or_404(
        News.objects.prefetch_related('content_images'),
        id=news_id, is_published=True
    )
    other_news = News.objects.filter(is_published=True).exclude(id=news_id).prefetch_related('content_images')[:3]
    return render(request, 'main/news_detail.html', {
        'news': news,
        'other_news': other_news
    })


def projects_list(request):
    """Список проектов"""
    projects_list = Project.objects.filter(is_active=True).order_by('-start_date').prefetch_related('content_images')
    paginator = Paginator(projects_list, 6)
    page_number = request.GET.get('page')
    projects = paginator.get_page(page_number)
    return render(request, 'main/projects_list.html', {'projects': projects})


def project_detail(request, project_id):
    """Детальная страница проекта"""
    project = get_object_or_404(
        Project.objects.prefetch_related('content_images'),
        id=project_id
    )
    other_projects = Project.objects.filter(is_active=True).exclude(id=project_id).prefetch_related('content_images')[:3]
    return render(request, 'main/project_detail.html', {
        'project': project,
        'other_projects': other_projects
    })


def support_measures_list(request):
    """Список мер поддержки с поиском и фильтрами"""
    measures_qs = SupportMeasure.objects.all().prefetch_related('content_images')

    query = request.GET.get('q', '').strip()
    region = request.GET.get('region', '').strip()
    category = request.GET.get('category', '').strip()

    if query:
        measures_qs = measures_qs.filter(
            Q(title__icontains=query) | Q(description__icontains=query)
        )
    if category:
        measures_qs = measures_qs.filter(category=category)
    if region == 'federal':
        measures_qs = measures_qs.filter(region='')
    elif region:
        measures_qs = measures_qs.filter(Q(region=region) | Q(region=''))

    measures_qs = measures_qs.order_by('-created_at')
    total = measures_qs.count()

    paginator = Paginator(measures_qs, 12)
    page_number = request.GET.get('page')
    measures = paginator.get_page(page_number)

    filter_params = {}
    if query:
        filter_params['q'] = query
    if region:
        filter_params['region'] = region
    if category:
        filter_params['category'] = category
    filter_qs = urlencode(filter_params)

    # Полный справочник выбранного региона (показывается баннером и на детальной странице).
    selected_region_name = get_region_name(region) if region else ''
    region_reference = None
    if region and region != 'federal':
        region_reference = SupportReference.objects.filter(region=region).first()

    context = {
        'measures': measures,
        'federal_districts': FEDERAL_DISTRICTS,
        'categories': CATEGORY_CHOICES,
        'query': query,
        'selected_region': region,
        'selected_category': category,
        'total': total,
        'filter_qs': filter_qs,
        'selected_region_name': selected_region_name,
        'region_reference': region_reference,
    }
    return render(request, 'main/support_measures.html', context)


def events_list(request):
    """Список мероприятий"""
    # Предстоящие мероприятия с пагинацией
    upcoming_list = Event.objects.filter(
        status='published',
        start_date__gte=timezone.now()
    ).order_by('start_date').prefetch_related('content_images')
    upcoming_paginator = Paginator(upcoming_list, 6)
    upcoming_page = request.GET.get('upcoming_page')
    upcoming_events = upcoming_paginator.get_page(upcoming_page)

    # Прошедшие мероприятия с пагинацией
    past_list = Event.objects.filter(
        status='published',
        start_date__lt=timezone.now()
    ).order_by('-start_date').prefetch_related('content_images')
    past_paginator = Paginator(past_list, 6)
    past_page = request.GET.get('past_page')
    past_events = past_paginator.get_page(past_page)

    context = {
        'upcoming_events': upcoming_events,
        'past_events': past_events,
    }
    return render(request, 'main/events_list.html', context)


def event_detail(request, event_id):
    """Детальная страница мероприятия (без регистрации — Фаза 3)"""
    event = get_object_or_404(
        Event.objects.prefetch_related('content_images'),
        id=event_id, status='published'
    )
    context = {
        'event': event,
        'places_left': event.places_left(),
    }
    return render(request, 'main/event_detail.html', context)


def support_measure_detail(request, measure_id):
    """Детальная страница меры поддержки"""
    measure = get_object_or_404(
        SupportMeasure.objects.prefetch_related('content_images'),
        id=measure_id
    )

    # Другие меры поддержки для блока "Другие меры поддержки"
    other_measures = SupportMeasure.objects.exclude(id=measure_id).prefetch_related('content_images')[:3]

    # Регион: собственный у меры, либо переданный из отфильтрованного списка
    # (например, федеральная мера, открытая после выбора региона на карте).
    context_region = request.GET.get('region', '').strip()
    context_region_name = ''
    if context_region and context_region != 'federal':
        context_region_name = get_region_name(context_region)

    reference_region = measure.region
    if not reference_region and context_region_name:
        reference_region = context_region

    if reference_region:
        reference = SupportReference.objects.filter(region=reference_region).first()
        reference_label = get_region_name(reference_region) or ''
    else:
        reference = SupportReference.objects.filter(region='').first()
        reference_label = 'Федеральные меры'

    context = {
        'measure': measure,
        'other_measures': other_measures,
        'reference': reference,
        'reference_slug': reference_region or 'federal',
        'reference_label': reference_label,
        'reference_is_federal': not reference_region,
        'context_region_name': context_region_name,
    }
    return render(request, 'main/support_measure_detail.html', context)


def _get_support_reference(region_code):
    """Справочник региона; код 'federal' — федеральный (region='')."""
    if region_code == 'federal':
        region_code = ''
    return get_object_or_404(SupportReference, region=region_code)


def support_reference(request, region_code):
    """Полный справочник мер поддержки региона, отрендеренный на странице."""
    reference = _get_support_reference(region_code)
    context = {
        'reference': reference,
        'reference_slug': reference.url_code,
        'reference_label': reference.region_name,
    }
    return render(request, 'main/support_reference.html', context)


def support_reference_download(request, region_code):
    """Скачивание исходного Markdown-файла справочника (как отдельный файл)."""
    reference = _get_support_reference(region_code)
    if reference.region:
        filename = f'Меры поддержки — {reference.region_name}.md'
    else:
        filename = 'Федеральные меры поддержки.md'
    response = HttpResponse(reference.content, content_type='text/markdown; charset=utf-8')
    response['Content-Disposition'] = (
        'attachment; filename="support-measures-%s.md"; filename*=UTF-8\'\'%s'
        % (reference.url_code, quote(filename))
    )
    return response
