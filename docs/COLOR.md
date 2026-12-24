# Màu: bảng tương phản

Tính 24/12/2026 theo công thức WCAG tương đối (sRGB→linear→luminance→ratio), số thật không làm tròn sớm. Soát hai lần độc lập (Claude + Codex phiên review kiến trúc), khớp tới 2 số lẻ. Nguồn: `UI-SPEC.md` mục 8.

| Cặp | Hex | Tỉ lệ | Ngưỡng cần | Đạt |
|---|---|---:|---|---|
| `--text` / `--canvas` | `#1c1f25` / `#eff0f3` | 14.49:1 | 4.5:1 (chữ thường) | ✅ |
| `--text` / `--surface` | `#1c1f25` / `#ffffff` | 16.51:1 | 4.5:1 | ✅ |
| `--muted` / `--canvas` | `#4d525c` / `#eff0f3` | 6.88:1 | 4.5:1 | ✅ |
| `--muted` / `--surface` | `#4d525c` / `#ffffff` | 7.84:1 | 4.5:1 | ✅ |
| `--link` / `--surface` | `#2c3f96` / `#ffffff` | 9.30:1 | 4.5:1 | ✅ |
| trắng / `--strong` (khối CI, code) | `#ffffff` / `#22284d` | 14.20:1 | 4.5:1 | ✅ |
| `--danger` / `--danger-soft` | `#a3241d` / `#fdf0ee` | 6.68:1 | 4.5:1 | ✅ |
| `--ok-text` / `--ok-soft` | `#1f5a36` / `#edf6f0` | 7.40:1 | 4.5:1 | ✅ |
| trắng / `--brand` (nút đặc) | `#ffffff` / `#4055c4` | 6.34:1 | 4.5:1 | ✅ |
| `--control` / `--surface` (viền input/control, không phải chữ) | `#787d88` / `#ffffff` | 4.13:1 | 3:1 | ✅ |
| `--line` / `--surface` (viền phân cách, trang trí) | `#cdd0d8` / `#ffffff` | 1.54:1 | không bắt buộc | — |

Không có cặp nào dưới ngưỡng. Khi đổi bất kỳ giá trị hex nào ở trên trong `report/style.css`, tính lại bảng này trước khi merge — đừng giả định một đổi nhỏ không ảnh hưởng tương phản.

Cấu trúc token: root khai hex trực tiếp làm token vai trò (không có lớp "màu gốc" tách riêng); `scene()` có thêm lớp alias component (`--tone`/`--ground`) cho riêng sơ đồ.
