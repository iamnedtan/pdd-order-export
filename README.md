# 拼多多订单导出 Chrome 插件 / PDD Order Export Chrome Extension

Export all your Pinduoduo buyer orders to a CSV file directly from `mobile.pinduoduo.com`, with no DevTools breakpoints needed.

Based on the method by [zodiac1111](https://github.com/zodiac1111/Pinduoduo-buyer-order-export).

---

## 安装 / Installation

1. Open Chrome and go to `chrome://extensions/`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked**
4. Select the `pdd-order-export` folder

---

## 使用 / Usage

1. Go to [https://mobile.pinduoduo.com/](https://mobile.pinduoduo.com/) and log in
2. Navigate to **我的订单 → 查看全部** (My Orders → View All)
3. Click the extension icon in your toolbar
4. Click **自动滚动并导出 / Auto-scroll & Export**
   - The extension will automatically scroll down to load all your orders
   - Once all orders are loaded, a CSV file is downloaded automatically
5. Open the CSV in Excel or Google Sheets (UTF-8 BOM encoded for compatibility)

### Alternatively (manual scroll)
Scroll to the bottom of your orders list yourself, then click **仅导出当前订单 / Export loaded orders**.

---

## CSV Columns

| Column | Description |
|--------|-------------|
| 订单号 | Order SN |
| 下单时间 | Order date/time |
| 店铺 | Store name |
| 状态 | Order status |
| 商品名称 | Product name |
| 规格 | Variant/spec |
| 商品单价 | Unit price |
| 数量 | Quantity |
| 订单总额 | Order total |
| 商品链接 | Product URL |
| 类型 | Order type (普通订单 / 多多买菜) |

---

## Notes

- Supports regular orders (type 1) and 多多买菜 grocery orders (type 2)
- With a date range set, auto-scroll stops as soon as it reaches orders older than the range
- Otherwise it stops once no new orders load for ~6 seconds
- After updating the extension, reload it in `chrome://extensions/` and refresh the orders page
- Large order histories (1000+) may take a minute or two to load

---

## Credits

Original method: [zodiac1111/Pinduoduo-buyer-order-export](https://github.com/zodiac1111/Pinduoduo-buyer-order-export)
