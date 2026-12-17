---
knowledge_id: accept_no_tax_receipts_for_service_but_require_tax_for_refunds
category: process
aliases:
  - 没有税也可以做维修
  - 无税收据可开服务
  - 退款才需要税额
  - 不要因为没税拒绝维修
search_terms:
  - receipt with no tax valid for service
  - tax paid required for refund
  - no sales tax receipt
  - service setup without tax
  - refund tax requirement
risk_tags:
  - service_delay_risk
  - refund_control_risk
scenario_tags:
  - no_tax_receipt
  - service_request
  - refund_request
  - amazon_receipt
training_topic: Tax visibility rules for service versus refund
source_doc: Receipt Validation -Updated version-01062026.pdf
source_section: Amazon receipt example
source_page: 11
applicable_scope:
  - Tier 1
  - customer service
  - customer care agents
confidence: high
---

# Accept no-tax receipts for service but require tax for refunds

## Rule

A receipt with no tax paid can still be valid for setting up service, but tax paid is needed when processing a refund.

## Do

- Proceed with service setup when the receipt otherwise validates even if no tax was paid.
- Check for tax paid information when the case involves a refund.

## Avoid

- Do not reject a service request solely because the valid receipt shows no tax paid.
- Do not process a refund without reviewing the tax paid requirement.

