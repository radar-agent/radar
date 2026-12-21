### Fixed

- `radar intercom conversations` now ties nearly every conversation to its company. When a conversation isn't tied to one in Intercom, Radar reads its customer's companies (one read per customer) and fills `company`, with `company_from` saying where it came from and `companies` listing them all when the customer is in several. Each conversation also carries its customer's Intercom id (`customer`) and their id in your own app (`customer_external_id`, masked when it looks like an email address), so a report can match conversations to your own users and accounts.
