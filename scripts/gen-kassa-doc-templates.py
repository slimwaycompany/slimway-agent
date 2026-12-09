import openpyxl, sys
from openpyxl.styles import Font, Alignment, Border, Side
from openpyxl.worksheet.page import PageMargins
thin=Side(style='thin'); B=Border(left=thin,right=thin,top=thin,bottom=thin); U=Border(bottom=thin)
F=lambda s=9,b=False,i=False: Font(name='Arial',size=s,bold=b,italic=i)
C=Alignment(horizontal='center',vertical='center',wrap_text=True); L=Alignment(horizontal='left',vertical='center',wrap_text=True); R=Alignment(horizontal='right',vertical='center')
def build(kind,out):
    wb=openpyxl.Workbook(); ws=wb.active; ws.title='РКО' if kind=='rko' else 'ПКО'
    cols=12  # A..L order; N..Q receipt for pko
    widths={'A':8,'B':8,'C':8,'D':8,'E':8,'F':8,'G':8,'H':8,'I':8,'J':8,'K':8,'L':8,'M':2,'N':9,'O':9,'P':9,'Q':9}
    if kind=='rko':
        widths={k:(10.5 if k<'M' else 0.5) for k in widths}
    for k,v in widths.items(): ws.column_dimensions[k].width=v
    last='L'
    def put(cell,val,font=F(),al=L,border=None,merge=None):
        ws[cell]=val; ws[cell].font=font; ws[cell].alignment=al
        if merge:
            ws.merge_cells(merge)
            if border:
                for row in ws[merge]:
                    for c in row: c.border=border
        elif border: ws[cell].border=border
    form='КО-1' if kind=='pko' else 'КО-2'
    put('H1',f'Унифицированная форма № {form}',F(7),R,merge='H1:L1')
    put('H2','утверждена приказом Министра финансов РК',F(7),R,merge='H2:L2')
    put('H3','от 20 декабря 2012 года № 562',F(7),R,merge='H3:L3')
    put('A5','{org_name}',F(10,True),L,U,'A5:G5')
    put('H5','ИИН/БИН',F(8),R)
    put('I5','{bin}',F(10,True),C,B,'I5:L5')
    put('A6','организация',F(7,i=True),C,merge='A6:G6')
    put('A7','{branch_address} {branch_short}',F(8),L,U,'A7:L7')
    put('A8','филиал, адрес',F(7,i=True),C,merge='A8:L8')
    put('H10','Номер документа',F(8),C,B,'H10:I10'); put('J10','Дата составления',F(8),C,B,'J10:L10')
    title='ПРИХОДНЫЙ КАССОВЫЙ ОРДЕР' if kind=='pko' else 'РАСХОДНЫЙ КАССОВЫЙ ОРДЕР'
    put('A11',title,F(12,True),L,merge='A11:G11')
    put('H11','{doc_no}',F(10,True),C,B,'H11:I11'); put('J11','{doc_date}',F(10,True),C,B,'J11:L11')
    ws.row_dimensions[11].height=20
    # accounts table
    if kind=='pko':
        hdr=[('A13','Дебет','A13:B14'),('C13','Кредит','C13:F13'),('C14','корреспондирующий счёт, субсчёт','C14:F14'),('G13','Сумма, KZT','G13:I14'),('J13','Код целевого назначения','J13:L14')]
        vals=[('A15','{cash_account}','A15:B15'),('C15','{corr_account}','C15:F15'),('G15','{amount}','G15:I15'),('J15','{purpose_code}','J15:L15')]
    else:
        hdr=[('A13','Дебет','A13:D13'),('A14','корреспондирующий счёт, субсчёт','A14:D14'),('E13','Кредит','E13:F14'),('G13','Сумма, KZT','G13:I14'),('J13','Код целевого назначения','J13:L14')]
        vals=[('A15','{corr_account}','A15:D15'),('E15','{cash_account}','E15:F15'),('G15','{amount}','G15:I15'),('J15','{purpose_code}','J15:L15')]
    for c,v,m in hdr: put(c,v,F(8),C,B,m)
    for c,v,m in vals: put(c,v,F(10,True),C,B,m)
    ws.row_dimensions[14].height=24; ws.row_dimensions[15].height=18
    r=17
    if kind=='pko':
        rows=[('Принято от','{person_name}'),('Основание','{basis}'),('Сумма','{amount_words}'),('Приложение','{attachment}')]
    else:
        rows=[('Выдать','{person_name}'),('Основание','{basis}'),('Сумма','{amount_words}'),('Приложение','{attachment}')]
    for lab,v in rows:
        put(f'A{r}',lab,F(9),L,merge=f'A{r}:B{r}'); put(f'C{r}',v,F(10,True),L,U,f'C{r}:L{r}'); ws.row_dimensions[r].height=18; r+=1
    r+=1
    if kind=='rko':
        put(f'A{r}','Руководитель организации',F(9),L,merge=f'A{r}:C{r}'); put(f'D{r}','',F(9),C,U,f'D{r}:F{r}'); put(f'G{r}','{director}',F(9),L,U,f'G{r}:L{r}'); r+=1
        put(f'D{r}','подпись',F(7,i=True),C,merge=f'D{r}:F{r}'); put(f'G{r}','расшифровка подписи',F(7,i=True),C,merge=f'G{r}:L{r}'); r+=1
    put(f'A{r}','Главный бухгалтер',F(9),L,merge=f'A{r}:C{r}'); put(f'D{r}','',F(9),C,U,f'D{r}:F{r}'); put(f'G{r}','{chief_accountant}',F(9),L,U,f'G{r}:L{r}'); r+=1
    put(f'D{r}','подпись',F(7,i=True),C,merge=f'D{r}:F{r}'); put(f'G{r}','расшифровка подписи',F(7,i=True),C,merge=f'G{r}:L{r}'); r+=2
    if kind=='rko':
        put(f'A{r}','Получил',F(9),L,merge=f'A{r}:B{r}'); put(f'C{r}','{amount_words}',F(9,True),L,U,f'C{r}:L{r}'); r+=1
        put(f'C{r}','сумма прописью',F(7,i=True),C,merge=f'C{r}:L{r}'); r+=1
        put(f'A{r}','{doc_date_long}',F(9),L,merge=f'A{r}:D{r}'); put(f'E{r}','Подпись получателя',F(9),R,merge=f'E{r}:G{r}'); put(f'H{r}','',F(9),C,U,f'H{r}:L{r}'); r+=2
        put(f'A{r}','По',F(9),L); put(f'B{r}','{person_doc}',F(9),L,U,f'B{r}:L{r}'); r+=1
        put(f'B{r}','наименование, номер, дата и место выдачи документа, удостоверяющего личность получателя',F(7,i=True),C,merge=f'B{r}:L{r}'); r+=2
        put(f'A{r}','Выдал кассир',F(9),L,merge=f'A{r}:C{r}'); put(f'D{r}','',F(9),C,U,f'D{r}:F{r}'); put(f'G{r}','{cashier}',F(9),L,U,f'G{r}:L{r}'); r+=1
        put(f'D{r}','подпись',F(7,i=True),C,merge=f'D{r}:F{r}'); put(f'G{r}','расшифровка подписи',F(7,i=True),C,merge=f'G{r}:L{r}'); r+=1
    else:
        put(f'A{r}','Получил кассир',F(9),L,merge=f'A{r}:C{r}'); put(f'D{r}','',F(9),C,U,f'D{r}:F{r}'); put(f'G{r}','{cashier}',F(9),L,U,f'G{r}:L{r}'); r+=1
        put(f'D{r}','подпись',F(7,i=True),C,merge=f'D{r}:F{r}'); put(f'G{r}','расшифровка подписи',F(7,i=True),C,merge=f'G{r}:L{r}'); r+=1
        # receipt N..Q
        for i in range(1,r+1):
            ws[f'M{i}'].border=Border(left=Side(style='dashDot'))
        q=[(5,'{org_name}',F(9,True)),(6,'организация',F(7,i=True)),(8,'КВИТАНЦИЯ',F(11,True)),(9,'к приходному кассовому ордеру',F(8)),(10,'№ {doc_no} от {doc_date}',F(9,True)),
           (12,'Принято от',F(8)),(13,'{person_name}',F(9,True)),(15,'Основание',F(8)),(16,'{basis}',F(9,True)),(18,'Сумма {amount} KZT',F(9,True)),(19,'{amount_words}',F(8,True)),
           (21,'{doc_date_long}',F(8)),(22,'М.П. (штампа)',F(7,i=True)),(24,'Главный бухгалтер',F(8)),(25,'{chief_accountant}',F(8,True)),(27,'Кассир',F(8)),(28,'{cashier}',F(8,True))]
        for row,v,f in q:
            put(f'N{row}',v,f,C if row in (5,6,8,9,10,22) else L,(U if v.startswith('{') and row not in (10,) else None),f'N{row}:Q{row}')
            if row in (13,16,19): ws.row_dimensions[row].height=26
    ws.page_setup.paperSize=ws.PAPERSIZE_A4
    ws.page_setup.orientation='landscape' if kind=='pko' else 'portrait'
    ws.sheet_properties.pageSetUpPr.fitToPage=True; ws.page_setup.fitToWidth=1; ws.page_setup.fitToHeight=1
    ws.page_margins=PageMargins(left=0.4,right=0.4,top=0.4,bottom=0.4)
    ws.print_area=f"A1:{'Q' if kind=='pko' else 'L'}{max(r,29) if kind=='pko' else r}"
    ws.sheet_view.showGridLines=False
    wb.save(out)
import os
os.makedirs(sys.argv[1],exist_ok=True)
build('rko',os.path.join(sys.argv[1],'rko.xlsx')); build('pko',os.path.join(sys.argv[1],'pko.xlsx')); print('ok')
