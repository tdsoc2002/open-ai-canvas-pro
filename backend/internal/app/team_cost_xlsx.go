package app

import (
	"archive/zip"
	"bufio"
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// 订单表按行写入压缩包，不在内存中保留完整的原始订单或工作表 XML。
type costWorkbook struct {
	buf   bytes.Buffer
	zip   *zip.Writer
	names []string
}

type costSheet struct {
	out     *bufio.Writer
	rows    int
	columns int
}

const costSheetNS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const costRelNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const costPackageNS = "http://schemas.openxmlformats.org/package/2006/relationships"
const costSheetType = "application/vnd.openxmlformats-officedocument.spreadsheetml."

const costStyles = `<styleSheet xmlns="` + costSheetNS + `">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00####;[Red](#,##0.00####);0.00"/></numFmts>
<fonts count="3">
<font><sz val="11"/><color rgb="FF22344B"/><name val="Calibri"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
<font><b/><sz val="11"/><color rgb="FF075A58"/><name val="Calibri"/></font>
</fonts>
<fills count="5">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF203754"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFF0C5"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE4F4F1"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/>
<xf numFmtId="164" fontId="2" fillId="4" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

func (b *costWorkbook) sheet(name string, columns []string, fill func(*costSheet) error) error {
	if b.zip == nil {
		b.zip = zip.NewWriter(&b.buf)
	}
	b.names = append(b.names, name)
	file, err := b.zip.Create(fmt.Sprintf("xl/worksheets/sheet%d.xml", len(b.names)))
	if err != nil {
		return err
	}
	w := bufio.NewWriter(file)
	s := costSheet{out: w, columns: len(columns)}
	w.WriteString(xml.Header + `<worksheet xmlns="` + costSheetNS + `"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>`)
	head := make([]costCell, len(columns))
	for i, column := range columns {
		width := 18
		switch {
		case name == "记账说明":
			width = []int{25, 35, 80}[i]
		case strings.HasSuffix(column, "ID"):
			width = 37
		case strings.Contains(column, "折算"):
			width = 29
		case strings.Contains(column, "时间"):
			width = 26
		case strings.Contains(column, "画布") || strings.Contains(column, "镜头") || column == "模型" || strings.Contains(column, "均价"):
			width = 27
		}
		fmt.Fprintf(w, `<col min="%d" max="%d" width="%d" customWidth="1"/>`, i+1, i+1, width)
		head[i] = labelCell(column)
	}
	w.WriteString("</cols><sheetData>")
	if err := s.row(head...); err != nil {
		return err
	}
	if err := fill(&s); err != nil {
		return err
	}
	w.WriteString("</sheetData>")
	if s.rows > 1 && name != "记账说明" {
		fmt.Fprintf(w, `<autoFilter ref="A1:%s%d"/>`, costColumnName(len(columns)), s.rows)
	}
	switch name {
	case "记账说明":
		w.WriteString(`<dataValidations count="1"><dataValidation type="decimal" operator="greaterThanOrEqual" allowBlank="1" showErrorMessage="1" error="请输入非负数" sqref="B16 B18"><formula1>0</formula1></dataValidation></dataValidations>`)
	case "抽卡试算":
		if s.rows > 1 {
			fmt.Fprintf(w, `<dataValidations count="2"><dataValidation type="whole" operator="greaterThanOrEqual" allowBlank="1" showErrorMessage="1" error="请输入非负整数" sqref="H2:H%[1]d J2:J%[1]d"><formula1>0</formula1></dataValidation><dataValidation type="decimal" operator="greaterThanOrEqual" allowBlank="1" showErrorMessage="1" error="请输入非负数" sqref="I2:I%[1]d K2:K%[1]d N2:N%[1]d"><formula1>0</formula1></dataValidation></dataValidations>`, s.rows)
		}
	}
	w.WriteString("</worksheet>")
	return w.Flush()
}

func costColumnName(n int) string {
	name := ""
	for n > 0 {
		n--
		name = string(rune('A'+n%26)) + name
		n /= 26
	}
	return name
}

func (s *costSheet) row(cells ...costCell) error {
	if len(cells) != s.columns {
		return fmt.Errorf("工作表行列数不匹配")
	}
	if s.rows >= 1048576 {
		return BadAuthRequest("订单超出 Excel 单表行数限制，请缩小日期范围或导出 CSV")
	}
	s.rows++
	w := s.out
	row := strconv.Itoa(s.rows)
	w.WriteString(`<row r="` + row + `"`)
	if s.rows == 1 {
		w.WriteString(` ht="27" customHeight="1"`)
	} else if s.columns == 3 {
		w.WriteString(` ht="36" customHeight="1"`)
	}
	w.WriteString(">")
	for i, c := range cells {
		w.WriteString(`<c r="` + costColumnName(i+1) + row + `"`)
		switch c.kind {
		case costCount:
			w.WriteString("><v>" + c.value + "</v>")
		case costPoints:
			w.WriteString(` s="2"><v>` + c.value + "</v>")
		case costInput:
			w.WriteString(` s="3">`)
			if c.value != "" {
				w.WriteString("<v>" + c.value + "</v>")
			}
		case costFormula:
			// 只有内部的固定公式进入 f。画布、成员和模型等输入始终是 inlineStr。
			w.WriteString(` s="4"><f>`)
			if err := xml.EscapeText(w, []byte(c.value)); err != nil {
				return err
			}
			w.WriteString("</f>")
		default:
			if s.rows == 1 {
				w.WriteString(` s="1"`)
			} else if s.columns == 3 {
				w.WriteString(` s="5"`)
			}
			w.WriteString(` t="inlineStr"><is><t xml:space="preserve">`)
			if err := xml.EscapeText(w, []byte(c.value)); err != nil {
				return err
			}
			w.WriteString("</t></is>")
		}
		w.WriteString("</c>")
	}
	_, err := w.WriteString("</row>")
	return err
}

func (b *costWorkbook) finish() ([]byte, error) {
	var types, book, rels strings.Builder
	types.WriteString(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="` + costSheetType + `sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="` + costSheetType + `styles+xml"/>`)
	book.WriteString(`<workbook xmlns="` + costSheetNS + `" xmlns:r="` + costRelNS + `"><bookViews><workbookView/></bookViews><sheets>`)
	rels.WriteString(`<Relationships xmlns="` + costPackageNS + `"><Relationship Id="styles" Type="` + costRelNS + `/styles" Target="styles.xml"/>`)
	for i, name := range b.names {
		id := i + 1
		fmt.Fprintf(&types, `<Override PartName="/xl/worksheets/sheet%d.xml" ContentType="%sworksheet+xml"/>`, id, costSheetType)
		fmt.Fprintf(&book, `<sheet name="%s" sheetId="%d" r:id="rId%d"/>`, name, id, id)
		fmt.Fprintf(&rels, `<Relationship Id="rId%d" Type="%s/worksheet" Target="worksheets/sheet%d.xml"/>`, id, costRelNS, id)
	}
	types.WriteString("</Types>")
	book.WriteString(`</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`)
	rels.WriteString("</Relationships>")
	for _, part := range []struct{ path, content string }{
		{"[Content_Types].xml", types.String()},
		{"_rels/.rels", `<Relationships xmlns="` + costPackageNS + `"><Relationship Id="rId1" Type="` + costRelNS + `/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
		{"xl/workbook.xml", book.String()},
		{"xl/_rels/workbook.xml.rels", rels.String()},
		{"xl/styles.xml", costStyles},
	} {
		file, err := b.zip.Create(part.path)
		if err != nil {
			return nil, err
		}
		if _, err = io.WriteString(file, xml.Header+part.content); err != nil {
			return nil, err
		}
	}
	if err := b.zip.Close(); err != nil {
		return nil, err
	}
	return b.buf.Bytes(), nil
}
