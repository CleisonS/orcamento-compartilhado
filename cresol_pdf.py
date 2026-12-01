import io
import json
import re
import sys
from decimal import Decimal

from pypdf import PdfReader

MONTHS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ']
DATE = r'(\d{1,2})\s+(' + '|'.join(MONTHS) + r')\b'
AMOUNT = r'(-?\d[\d.]*,\d{2})'
HEADING = re.compile(r'DATA\s+DESCRI[ÇC][ÃA]O\s+CIDADE\s+VALOR EM R\$')


def cents(value):
    return int(Decimal(value.replace('.', '').replace(',', '.')) * 100)


def parse(data):
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted or len(reader.pages) > 30:
        raise ValueError()
    pages = [(page.extract_text(extraction_mode='layout') or '').upper() for page in reader.pages]
    if not pages or 'CRESOL' not in pages[0]:
        raise ValueError()
    due = re.search(r'VENCIMENTO\s+' + DATE + r'\s+(20\d{2})', pages[0])
    if not due:
        raise ValueError()
    day, month_name, year = due.groups()
    year, month = int(year), MONTHS.index(month_name) + 1
    rows = []
    subtotals = []
    for page in pages:
        if 'LANÇAMENTOS' not in page:
            continue
        lines = page.splitlines()
        active = [None, None]
        for line in lines:
            if not any(active) and 'MOVIMENTAÇÕES DA CONTA' not in line and not HEADING.search(line):
                continue
            heads = list(HEADING.finditer(line))
            if heads:
                for head in heads:
                    side = int(head.start() > len(line) / 2) if len(heads) == 1 else heads.index(head)
                    active[side] = head
                continue
            for side, head in enumerate(active):
                if not head:
                    continue
                start = head.start()
                city = line[start:head.end()]
                offset = head.group().find('CIDADE')
                money_offset = head.group().find('VALOR')
                # The amount is right-aligned with the end of the column header.
                money_text = line[start + money_offset - 4:head.end() + 4]
                value = re.search(AMOUNT, money_text)
                if re.search(r'\bTOTAL DE\b', line[max(0, start - 2):head.end()]) and value:
                    subtotals.append(cents(value.group(1)))
                    continue
                date = re.match(r'\s*' + DATE, city)
                description = city[head.group().find('DESCRI'):offset].strip()
                if date and description:
                    number, month_text = date.groups()
                    purchase_month = MONTHS.index(month_text) + 1
                    rows.append({'date': f'{year - (purchase_month > month):04d}-{purchase_month:02d}-{int(number):02d}',
                                 'description': description, 'amount': cents(value.group(1)) if value else None, '_side': side})
                elif rows and rows[-1]['_side'] == side:
                    installment = re.match(r'\s*(\d{1,2}/\d{1,2})\b', description)
                    if installment:
                        rows[-1]['installment'] = installment.group(1)
                    if rows[-1]['amount'] is None and value:
                        rows[-1]['amount'] = cents(value.group(1))
    if not rows or any(row['amount'] is None for row in rows):
        raise ValueError()
    for row in rows:
        del row['_side']
    return {'invoice': f'{year:04d}-{month:02d}', 'dueDate': f'{year:04d}-{month:02d}-{int(day):02d}',
            'rows': rows, 'matched': bool(subtotals and sum(subtotals) == sum(row['amount'] for row in rows))}


try:
    print(json.dumps(parse(sys.stdin.buffer.read()), ensure_ascii=True))
except Exception:
    sys.exit(2)
