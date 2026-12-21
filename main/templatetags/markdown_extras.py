import bleach
import markdown as md
from django import template
from django.utils.safestring import mark_safe
from markdown.extensions import Extension
from markdown.inlinepatterns import SimpleTagInlineProcessor

register = template.Library()

# HTML-теги, разрешённые в отрендеренном контенте
ALLOWED_TAGS = [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'br', 'hr',
    'strong', 'em', 'b', 'i', 'u', 's', 'del', 'ins',
    'mark', 'code', 'pre', 'blockquote', 'sup', 'sub', 'small',
    'ul', 'ol', 'li',
    'a', 'img',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
]

ALLOWED_ATTRIBUTES = {
    'a': ['href', 'title'],
    'img': ['src', 'alt', 'title', 'width', 'height'],
    'th': ['colspan', 'rowspan', 'align'],
    'td': ['colspan', 'rowspan', 'align'],
}

ALLOWED_PROTOCOLS = ['http', 'https', 'mailto']


class StrikethroughExtension(Extension):
    """Поддержка ~~зачёркнутого~~ текста (GitHub-стиль)."""
    def extendMarkdown(self, md):
        md.inlinePatterns.register(
            SimpleTagInlineProcessor(r'(~~)(.+?)\1', 'del'),
            'strikethrough',
            175,
        )


@register.filter(name='markdown', is_safe=True)
def render_markdown(value):
    """Преобразует Markdown в безопасный HTML."""
    if not value:
        return ''
    html = md.markdown(
        value,
        extensions=['extra', 'nl2br', 'sane_lists', StrikethroughExtension()],
        output_format='html5',
    )
    return mark_safe(bleach.clean(
        html,
        tags=ALLOWED_TAGS,
        attributes=ALLOWED_ATTRIBUTES,
        protocols=ALLOWED_PROTOCOLS,
        strip=True,
    ))
