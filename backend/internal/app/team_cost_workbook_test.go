package app

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"
)

type costBookTestCell struct {
	Address string `xml:"r,attr"`
	Type    string `xml:"t,attr"`
	Text    string `xml:"is>t"`
	Value   string `xml:"v"`
	Formula string `xml:"f"`
}

func verifyCostWorkbook(t *testing.T, data []byte) {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	sheets := map[string]map[string]costBookTestCell{}
	for _, file := range reader.File {
		stream, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		var doc struct {
			Cells  []costBookTestCell `xml:"sheetData>row>c"`
			Sheets []struct {
				Name string `xml:"name,attr"`
			} `xml:"sheets>sheet"`
		}
		err = xml.NewDecoder(stream).Decode(&doc)
		stream.Close()
		if err != nil {
			t.Fatal(file.Name, err)
		}
		if file.Name == "xl/workbook.xml" {
			if len(doc.Sheets) != 8 || doc.Sheets[3].Name != "抽卡试算" || doc.Sheets[7].Name != "订单明细" {
				t.Fatal(doc.Sheets)
			}
		}
		cells := map[string]costBookTestCell{}
		for _, c := range doc.Cells {
			cells[c.Address] = c
		}
		sheets[file.Name] = cells
	}
	if len(sheets) != 13 || sheets["xl/workbook.xml"] == nil {
		t.Fatal("工作簿部件缺失")
	}
	sheet := func(i int) map[string]costBookTestCell { return sheets[fmt.Sprintf("xl/worksheets/sheet%d.xml", i)] }
	if sheet(1)["B5"].Value != "1.550001" || sheet(1)["B6"].Value != "1.000000" || sheet(1)["B9"].Value != "5" {
		t.Fatal("总账金额不符")
	}
	for i, col := range map[int]string{2: "E", 3: "G", 5: "C", 6: "G", 7: "B", 8: "I"} {
		var sum int64
		for row := 2; ; row++ {
			c, ok := sheet(i)[col+strconv.Itoa(row)]
			if !ok {
				break
			}
			v, err := strconv.ParseFloat(c.Value, 64)
			if err != nil || c.Type != "" {
				t.Fatal(i, c)
			}
			sum += int64(math.Round(v * 1e6))
		}
		if sum != 1550001 {
			t.Fatalf("第 %d 表实扣合计 %d", i, sum)
		}
	}
	orders := sheet(8)
	if len(orders) != 27*6 || orders["D2"].Type != "inlineStr" || orders["D2"].Text != "=1+2" || orders["D2"].Formula != "" {
		t.Fatal("订单数量或文本转义错误")
	}
	if sheet(1)["B16"].Value != "" || !strings.Contains(orders["AA2"].Formula, "'记账说明'!$B$16") || !strings.Contains(sheet(1)["B20"].Formula, "B5+B6+B19") {
		t.Fatal("折算或项目预算公式错误")
	}
	plan := sheet(4)
	if plan["F3"].Value != "" || plan["I3"].Value != "" || !strings.Contains(plan["L3"].Formula, "H3*I3+J3*K3") {
		t.Fatal("新增镜头模板不应携带历史单价或实扣")
	}
	if plan["D2"].Value != "1" || plan["E2"].Value != "3" || plan["I2"].Value != "0.600001" || plan["K2"].Value != "0.900000" ||
		!strings.Contains(plan["L2"].Formula, "H2*I2+J2*K2") || !strings.Contains(plan["M2"].Formula, "SUM(F2:G2)+L2") || !strings.Contains(plan["O2"].Formula, "N2-M2") {
		t.Fatal("试算均价和计算引用错误", plan)
	}
}
