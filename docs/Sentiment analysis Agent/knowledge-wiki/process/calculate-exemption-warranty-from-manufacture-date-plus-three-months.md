---
knowledge_id: calculate_exemption_warranty_from_manufacture_date_plus_three_months
category: process
aliases:
  - 豁免按生产日期加三个月算保修
  - 生产日期加三个月作为保修开始
  - 一次性豁免先算是否在保
  - 不要直接用生产日期算
search_terms:
  - manufacture date plus three months warranty
  - one-time exemption warranty calculation
  - adjusted warranty start date
  - missing receipt warranty check
  - product specific warranty term
risk_tags:
  - warranty_date_error
  - invalid_service_approval
  - process_noncompliance
scenario_tags:
  - one_time_exemption
  - missing_receipt
  - manufacture_date_warranty_check
training_topic: Warranty calculation for receipt exemption
source_doc: Receipt Validation -Updated version-01062026.pdf
source_section: The receipt cannot be found – the one-time exemption
source_page: 21
applicable_scope:
  - Tier 1
  - customer service
  - customer care agents
confidence: high
---

# Calculate exemption warranty from manufacture date plus three months

## Rule

For a one-time exemption, check warranty by adding three months to the manufacture date, then applying the product-specific warranty term from that adjusted warranty start date.

## Do

- Identify the unit manufacture date.
- Add three months to the manufacture date to determine the adjusted warranty start date.
- Apply the product’s specific warranty term from the adjusted start date.
- Confirm the unit is still under warranty before offering the exemption.

## Avoid

- Do not base the one-time exemption warranty check on the manufacture date alone without adding three months.
- Do not offer the exemption if the adjusted warranty calculation shows the unit is out of warranty.

