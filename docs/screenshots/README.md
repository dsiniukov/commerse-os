# Screenshots

Captured on 4 Dec 2026 from the running application in a disposable Compose project (`commerse-os-remed-smoke`, at http://127.0.0.1:3300), started from an empty database. The data is the demo seed plus two orders created for these frames. The normal demo database was not used.

Desktop frames use a 1440×900 CSS viewport and the phone frame uses 390×844. All are captured at a device pixel ratio of 2, so the files are 2880×1800 and 780×1688 pixels. Each frame was taken after charts and entry animations finished.

| File | Screen |
| --- | --- |
| [01-overview.png](01-overview.png) | Dashboard KPIs, the 30-day confirmed value chart, and status counts |
| [02-products.png](02-products.png) | Product catalog with stock status and actions |
| [03-inventory-movements.png](03-inventory-movements.png) | Inventory history, including the deduction from a confirmed order |
| [04-orders.png](04-orders.png) | Order list |
| [05-create-order.png](05-create-order.png) | Draft order with an estimated total |
| [06-order-confirmed.png](06-order-confirmed.png) | Confirmed order, broker acceptance, price snapshots, and processing history |
| [07-order-recovery.png](07-order-recovery.png) | Dispatch failed while that project's RabbitMQ was stopped, with Retry dispatch |
| [08-activity.png](08-activity.png) | Persisted order events |
| [09-mobile.png](09-mobile.png) | Overview on a phone-sized viewport |

RabbitMQ for that project was started again after the recovery frame.
