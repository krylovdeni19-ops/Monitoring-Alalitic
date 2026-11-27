"""Настройка распакованного комплекта для одного ПФЦ. Python 3, без зависимостей."""
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

root = Path(__file__).resolve().parent

def main():
    raw = input('Адрес опубликованного сайта GitHub Pages: ').strip()
    site = urlsplit(raw)
    if (site.scheme != 'https' or not re.fullmatch(r'[a-z0-9-]+\.github\.io', site.netloc)
            or site.query or site.fragment or not re.fullmatch(r'/?(?:[\w.-]+/?)?', site.path)
            or any(part in {'.', '..'} for part in site.path.split('/'))):
        raise SystemExit('Введите адрес вида https://account.github.io/repository/ без index.html.')
    warehouse = input('Числовой ID склада из кабинета WB: ').strip()
    if not re.fullmatch(r'[1-9][0-9]{0,15}', warehouse):
        raise SystemExit('Введите ID склада цифрами, без пробелов и начальных нулей.')
    origin = f'https://{site.netloc}'
    directory = site.path.rstrip('/') + '/'
    if directory.endswith('/index.html/'):
        raise SystemExit('Уберите index.html из адреса сайта.')

    manifest_path = root / 'extension' / 'manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    manifest['content_scripts'][0]['matches'] = [origin + directory + '*']
    manifest['host_permissions'] = [
        entry for entry in manifest['host_permissions'] if not entry.endswith('.github.io/*')
    ] + [origin + '/*']
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    (root / 'extension' / 'deployment.js').write_text(
        f'const PFC_SITE_URL = {json.dumps(origin + directory)};\n'
        f'const PFC_WAREHOUSE_ID = {json.dumps(warehouse)};\n', encoding='utf-8')
    print('Расширение настроено. Для проекта чтения укажите SITE_ORIGIN = ' + origin)

if __name__ == '__main__':
    main()
