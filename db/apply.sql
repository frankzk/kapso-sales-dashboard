-- apply.sql — esquema completo + RLS, en orden, en un solo comando (generado).
--   psql "$DATABASE_URL" -f db/apply.sql
-- (las rutas de \ir son relativas a este archivo)
--
-- NO EDITAR A MANO: lo regenera `node scripts/gen-apply.mjs`.
\echo 'Applying 0001_init.sql'
\ir migrations/0001_init.sql
\echo 'Applying 0002_rollups.sql'
\ir migrations/0002_rollups.sql
\echo 'Applying 0003_refunds.sql'
\ir migrations/0003_refunds.sql
\echo 'Applying policies.sql'
\ir ../supabase/policies.sql
\echo 'Applying 0004_leads.sql'
\ir migrations/0004_leads.sql
\echo 'Applying 0005_message_timing.sql'
\ir migrations/0005_message_timing.sql
\echo 'Applying 0006_kapso_only_orders.sql'
\ir migrations/0006_kapso_only_orders.sql
\echo 'Applying 0007_lead_signals.sql'
\ir migrations/0007_lead_signals.sql
\echo 'Applying 0008_lead_source.sql'
\ir migrations/0008_lead_source.sql
\echo 'Applying 0009_lead_inbound.sql'
\ir migrations/0009_lead_inbound.sql
\echo 'Applying 0010_sin_stock_open.sql'
\ir migrations/0010_sin_stock_open.sql
\echo 'Applying 0011_meta_ads.sql'
\ir migrations/0011_meta_ads.sql
\echo 'Applying 0012_lead_wa_number.sql'
\ir migrations/0012_lead_wa_number.sql
\echo 'Applying 0013_draft_orders.sql'
\ir migrations/0013_draft_orders.sql
\echo 'Applying 0014_flow_webhook_secret.sql'
\ir migrations/0014_flow_webhook_secret.sql
\echo 'Applying 0015_browse_template_config.sql'
\ir migrations/0015_browse_template_config.sql
\echo 'Applying 0016_quick_replies.sql'
\ir migrations/0016_quick_replies.sql
\echo 'Applying 0017_telegram_summary.sql'
\ir migrations/0017_telegram_summary.sql
\echo 'Applying 0018_meta_marketing.sql'
\ir migrations/0018_meta_marketing.sql
\echo 'Applying 0019_meta_multi_account.sql'
\ir migrations/0019_meta_multi_account.sql
\echo 'Applying 0020_yape_routing.sql'
\ir migrations/0020_yape_routing.sql
\echo 'Applying 0021_yape_alert_sent.sql'
\ir migrations/0021_yape_alert_sent.sql
\echo 'Applying 0022_shipments.sql'
\ir migrations/0022_shipments.sql
\echo 'Applying 0023_shipment_calls.sql'
\ir migrations/0023_shipment_calls.sql
\echo 'Applying 0024_import_batches.sql'
\ir migrations/0024_import_batches.sql
\echo 'Applying 0025_fenix_stock.sql'
\ir migrations/0025_fenix_stock.sql
\echo 'Applying 0026_shipment_states_v2.sql'
\ir migrations/0026_shipment_states_v2.sql
\echo 'Applying 0027_shipment_suggestions.sql'
\ir migrations/0027_shipment_suggestions.sql
\echo 'Applying 0028_shipment_transferido.sql'
\ir migrations/0028_shipment_transferido.sql
\echo 'Applying 0029_winback_template_config.sql'
\ir migrations/0029_winback_template_config.sql
\echo 'Applying 0030_attribution.sql'
\ir migrations/0030_attribution.sql
\echo 'Applying 0031_yape_vision_checks.sql'
\ir migrations/0031_yape_vision_checks.sql
\echo 'Applying 0032_lead_ship_address.sql'
\ir migrations/0032_lead_ship_address.sql
\echo 'Applying 0033_kapso_webhook_secret.sql'
\ir migrations/0033_kapso_webhook_secret.sql
\echo 'Applying 0034_scope_label_tables.sql'
\ir migrations/0034_scope_label_tables.sql
\echo 'Applying 0035_seguimiento_drip.sql'
\ir migrations/0035_seguimiento_drip.sql
\echo 'Applying 0036_attention_waves.sql'
\ir migrations/0036_attention_waves.sql
\echo 'Applying 0037_whatsapp_outbox.sql'
\ir migrations/0037_whatsapp_outbox.sql
\echo 'Applying 0038_aliclik_reprogramming.sql'
\ir migrations/0038_aliclik_reprogramming.sql
\echo 'Applying 0039_shipment_province.sql'
\ir migrations/0039_shipment_province.sql
\echo 'Applying 0040_cart_sequence.sql'
\ir migrations/0040_cart_sequence.sql
\echo 'Applying 0041_fenix_stock_movements.sql'
\ir migrations/0041_fenix_stock_movements.sql
\echo 'Applying 0042_shipment_call_note_edit.sql'
\ir migrations/0042_shipment_call_note_edit.sql
\echo 'Applying 0043_fenix_direct_guides.sql'
\ir migrations/0043_fenix_direct_guides.sql
\echo 'Applying 0044_lead_first_inbound_text.sql'
\ir migrations/0044_lead_first_inbound_text.sql
\echo 'Applying 0045_order_master.sql'
\ir migrations/0045_order_master.sql
\echo 'Applying 0046_geo_peru.sql'
\ir migrations/0046_geo_peru.sql
\echo 'Applying 0047_shipment_gestion.sql'
\ir migrations/0047_shipment_gestion.sql
\echo 'Applying 0048_courier_reports.sql'
\ir migrations/0048_courier_reports.sql
\echo 'Applying 0049_yape_payments.sql'
\ir migrations/0049_yape_payments.sql
\echo 'Applying 0050_costs.sql'
\ir migrations/0050_costs.sql
\echo 'Applying 0051_order_geo.sql'
\ir migrations/0051_order_geo.sql
\echo 'Applying 0052_store_anthropic_key.sql'
\ir migrations/0052_store_anthropic_key.sql
\echo 'Applying 0053_revoke_default_grants.sql'
\ir migrations/0053_revoke_default_grants.sql
\echo 'Applying 0054_aliclik_api.sql'
\ir migrations/0054_aliclik_api.sql
\echo 'Applying 0055_aliclik_catalog.sql'
\ir migrations/0055_aliclik_catalog.sql
\echo 'Applying 0056_aliclik_order_requests.sql'
\ir migrations/0056_aliclik_order_requests.sql
\echo 'Applying 0057_aliclik_webhook_events.sql'
\ir migrations/0057_aliclik_webhook_events.sql
\echo 'Applying 0058_tanders.sql'
\ir migrations/0058_tanders.sql
\echo 'Applying 0059_lead_queue_counts.sql'
\ir migrations/0059_lead_queue_counts.sql
\echo 'Applying 0060_aliclik_collect_amount.sql'
\ir migrations/0060_aliclik_collect_amount.sql
\echo 'Applying 0061_shalom_api.sql'
\ir migrations/0061_shalom_api.sql
\echo 'Applying 0062_tanders_tracking.sql'
\ir migrations/0062_tanders_tracking.sql
\echo 'Applying 0063_tanders_label.sql'
\ir migrations/0063_tanders_label.sql
\echo 'Applying 0064_rider_settlements.sql'
\ir migrations/0064_rider_settlements.sql
\echo 'Applying 0065_settlement_fees.sql'
\ir migrations/0065_settlement_fees.sql
\echo 'Applying 0066_delivery_routes.sql'
\ir migrations/0066_delivery_routes.sql
\echo 'Applying 0067_routes_multistore.sql'
\ir migrations/0067_routes_multistore.sql
\echo 'Applying 0068_direct_collected.sql'
\ir migrations/0068_direct_collected.sql
\echo 'Applying 0069_master_search_trigram.sql'
\ir migrations/0069_master_search_trigram.sql
\echo 'Applying 0070_cost_tariffs_source.sql'
\ir migrations/0070_cost_tariffs_source.sql
\echo 'Applying 0071_meta_ad_product_mapping.sql'
\ir migrations/0071_meta_ad_product_mapping.sql
\echo 'Applying 0072_aliclik_tariffs_from_reports.sql'
\ir migrations/0072_aliclik_tariffs_from_reports.sql
\echo 'Applying 0073_shalom_order_draft.sql'
\ir migrations/0073_shalom_order_draft.sql
\echo 'Applying 0074_meta_ad_insights_daily.sql'
\ir migrations/0074_meta_ad_insights_daily.sql
\echo 'Applying 0075_meta_ad_performance.sql'
\ir migrations/0075_meta_ad_performance.sql
\echo 'Applying 0076_payment_total.sql'
\ir migrations/0076_payment_total.sql
\echo 'Applying 0077_settlement_row_matching.sql'
\ir migrations/0077_settlement_row_matching.sql
\echo 'Applying 0078_order_coverage.sql'
\ir migrations/0078_order_coverage.sql
\echo 'Applying 0079_coverage_region_first.sql'
\ir migrations/0079_coverage_region_first.sql
\echo 'Applying 0080_swayp_guides.sql'
\ir migrations/0080_swayp_guides.sql
\echo 'Applying 0081_coverage_district_aliases.sql'
\ir migrations/0081_coverage_district_aliases.sql
\echo 'Applying 0082_meta_campaign_data_quality.sql'
\ir migrations/0082_meta_campaign_data_quality.sql
\echo 'Applying 0083_coverage_owned_by_db.sql'
\ir migrations/0083_coverage_owned_by_db.sql
\echo 'Applying 0084_tanders_payment_check.sql'
\ir migrations/0084_tanders_payment_check.sql
\echo 'Applying 0085_ayacucho_huamanga_tariff_alias.sql'
\ir migrations/0085_ayacucho_huamanga_tariff_alias.sql
\echo 'Applying 0086_mom_phase1.sql'
\ir migrations/0086_mom_phase1.sql
\echo 'Applying 0087_mom_phase2_dispatch.sql'
\ir migrations/0087_mom_phase2_dispatch.sql
\echo 'Applying 0088_mom_macro_navigation.sql'
\ir migrations/0088_mom_macro_navigation.sql
\echo 'Applying 0089_order_master_mom_counts.sql'
\ir migrations/0089_order_master_mom_counts.sql
\echo 'Applying 0090_mom_phase3_routing.sql'
\ir migrations/0090_mom_phase3_routing.sql
\echo 'Applying 0091_canete_agency_coverage.sql'
\ir migrations/0091_canete_agency_coverage.sql
\echo 'Applying 0092_multiple_payment_differences.sql'
\ir migrations/0092_multiple_payment_differences.sql
\echo 'Applying 0093_settlement_line_corrections.sql'
\ir migrations/0093_settlement_line_corrections.sql
\echo 'Applying 0094_org_shopify_products.sql'
\ir migrations/0094_org_shopify_products.sql
\echo 'Applying 0095_dispatch_manifest_rider.sql'
\ir migrations/0095_dispatch_manifest_rider.sql
\echo 'Applying 0096_dispatch_route_kind.sql'
\ir migrations/0096_dispatch_route_kind.sql
\echo 'Applying 0097_dispatch_one_route_per_day.sql'
\ir migrations/0097_dispatch_one_route_per_day.sql
\echo 'Applying 0098_orders_shopify_note.sql'
\ir migrations/0098_orders_shopify_note.sql
\echo 'Applying 0099_merge_payment_required_substage.sql'
\ir migrations/0099_merge_payment_required_substage.sql
\echo 'Applying 0100_coverage_by_coordinates.sql'
\ir migrations/0100_coverage_by_coordinates.sql
\echo 'Applying 0101_order_master_phone_history.sql'
\ir migrations/0101_order_master_phone_history.sql
\echo 'Applying 0102_aliclik_health.sql'
\ir migrations/0102_aliclik_health.sql
\echo 'Applying 0103_leads_bsuid_identity.sql'
\ir migrations/0103_leads_bsuid_identity.sql
\echo 'Applying 0104_chatby_webhook_log.sql'
\ir migrations/0104_chatby_webhook_log.sql
\echo 'Applying 0105_leads_identity_sin_telefono.sql'
\ir migrations/0105_leads_identity_sin_telefono.sql
\echo 'Applying 0106_order_coverage_batch.sql'
\ir migrations/0106_order_coverage_batch.sql
\echo 'Applying 0107_ingest_anomalies.sql'
\ir migrations/0107_ingest_anomalies.sql
\echo 'Applying 0108_shalom_created_via.sql'
\ir migrations/0108_shalom_created_via.sql
\echo 'Applying 0109_aliclik_returned_backfill.sql'
\ir migrations/0109_aliclik_returned_backfill.sql
\echo 'Applying 0110_backfill_aliclik_report_status.sql'
\ir migrations/0110_backfill_aliclik_report_status.sql
\echo 'Applying 0111_api_owns_delivery_status.sql'
\ir migrations/0111_api_owns_delivery_status.sql
\echo 'Applying 0112_return_recovery.sql'
\ir migrations/0112_return_recovery.sql
\echo 'Applying 0113_wa_reply_templates.sql'
\ir migrations/0113_wa_reply_templates.sql
\echo 'Applying 0114_return_recovery_phone.sql'
\ir migrations/0114_return_recovery_phone.sql
\echo 'Applying 0115_order_prefix_por_tienda.sql'
\ir migrations/0115_order_prefix_por_tienda.sql
\echo 'Applying 0116_aliclik_sweep_state.sql'
\ir migrations/0116_aliclik_sweep_state.sql
\echo 'Applying 0117_aliclik_api_updated_at.sql'
\ir migrations/0117_aliclik_api_updated_at.sql
\echo 'Applying 0118_returned_source.sql'
\ir migrations/0118_returned_source.sql
\echo 'Applying 0119_reason_probed_at.sql'
\ir migrations/0119_reason_probed_at.sql
\echo 'Applying 0121_district_coverage.sql'
\ir migrations/0121_district_coverage.sql
\echo 'Applying 0122_confirmation_workbench.sql'
\ir migrations/0122_confirmation_workbench.sql
\echo 'Applying 0123_order_master_stale.sql'
\ir migrations/0123_order_master_stale.sql
\echo 'Applying 0124_meta_social_webhook_log.sql'
\ir migrations/0124_meta_social_webhook_log.sql
\echo 'Applying 0125_orders_cancel_reason.sql'
\ir migrations/0125_orders_cancel_reason.sql
\echo 'Applying 0126_store_collection_accounts.sql'
\ir migrations/0126_store_collection_accounts.sql
\echo 'Applying 0127_collect_alert_sent_at.sql'
\ir migrations/0127_collect_alert_sent_at.sql
\echo 'Applying 0128_order_master_payment_facts.sql'
\ir migrations/0128_order_master_payment_facts.sql
\echo 'Applying 0129_peru_districts_geografia.sql'
\ir migrations/0129_peru_districts_geografia.sql
\echo 'Applying 0130_lima_region_es_un_distrito.sql'
\ir migrations/0130_lima_region_es_un_distrito.sql
\echo 'Applying 0131_operation_completed_by.sql'
\ir migrations/0131_operation_completed_by.sql
\echo 'Applying 0132_order_sales.sql'
\ir migrations/0132_order_sales.sql
\echo 'Applying 0133_confirmation_cycle.sql'
\ir migrations/0133_confirmation_cycle.sql
\echo 'Applying 0134_group_gf_courier_foundation.sql'
\ir migrations/0134_group_gf_courier_foundation.sql
\echo 'Applying 0135_courier_lima_districts_from_master.sql'
\ir migrations/0135_courier_lima_districts_from_master.sql
\echo 'Applying 0136_courier_single_delivery_rejection_rate.sql'
\ir migrations/0136_courier_single_delivery_rejection_rate.sql
\echo 'Applying 0137_courier_district_availability.sql'
\ir migrations/0137_courier_district_availability.sql
\echo 'Applying 0138_group_gf_logistics_requests.sql'
\ir migrations/0138_group_gf_logistics_requests.sql
\echo 'Applying 0139_ad_products.sql'
\ir migrations/0139_ad_products.sql
\echo 'Applying 0140_lead_last_product.sql'
\ir migrations/0140_lead_last_product.sql
\echo 'Applying 0141_shipments_backfill_order_name.sql'
\ir migrations/0141_shipments_backfill_order_name.sql
\echo 'Applying 0142_ad_product_declarations.sql'
\ir migrations/0142_ad_product_declarations.sql
\echo 'Applying 0143_lead_cart_product.sql'
\ir migrations/0143_lead_cart_product.sql
\echo 'Applying 0144_lead_experiments.sql'
\ir migrations/0144_lead_experiments.sql
\echo 'Applying 0145_append_only_revoke_excess_grants.sql'
\ir migrations/0145_append_only_revoke_excess_grants.sql
\echo 'Applying 0146_read_lead_experiment_solo_humanos.sql'
\ir migrations/0146_read_lead_experiment_solo_humanos.sql
\echo 'Applying 0147_read_lead_experiment_franja.sql'
\ir migrations/0147_read_lead_experiment_franja.sql
\echo 'Applying 0148_aliclik_dispatch_date.sql'
\ir migrations/0148_aliclik_dispatch_date.sql
\echo 'Applying 0149_cod_points_require_delivery.sql'
\ir migrations/0149_cod_points_require_delivery.sql
\echo 'Applying 0150_lead_coverage_pushes.sql'
\ir migrations/0150_lead_coverage_pushes.sql
\echo 'Applying 0151_swayp_sku_map.sql'
\ir migrations/0151_swayp_sku_map.sql
\echo 'Applying 0152_tanders_payment_checked_at.sql'
\ir migrations/0152_tanders_payment_checked_at.sql
\echo 'Applying 0153_payment_gateway.sql'
\ir migrations/0153_payment_gateway.sql
\echo 'Applying 0154_tanders_operation_number_normalize.sql'
\ir migrations/0154_tanders_operation_number_normalize.sql
\echo 'Applying 0155_lead_insights_rollup.sql'
\ir migrations/0155_lead_insights_rollup.sql
\echo 'Applying 0156_orders_utm_meta.sql'
\ir migrations/0156_orders_utm_meta.sql
\echo 'Applying 0157_order_master_payment_check.sql'
\ir migrations/0157_order_master_payment_check.sql
\echo 'Applying 0158_order_payments_cobro_courier.sql'
\ir migrations/0158_order_payments_cobro_courier.sql
\echo 'Applying 0159_gf_route_loads.sql'
\ir migrations/0159_gf_route_loads.sql
\echo 'Applying 0160_flowcl_payment_links.sql'
\ir migrations/0160_flowcl_payment_links.sql
\echo 'Applying 0161_flowcl_store_credentials.sql'
\ir migrations/0161_flowcl_store_credentials.sql
\echo 'Applying 0162_rider_daily_pay.sql'
\ir migrations/0162_rider_daily_pay.sql
\echo 'Applying 0163_meta_ads_heredar_producto_por_conjunto.sql'
\ir migrations/0163_meta_ads_heredar_producto_por_conjunto.sql
\echo 'Applying 0164_shopify_product_images.sql'
\ir migrations/0164_shopify_product_images.sql
\echo 'Applying 0165_fenix_stock_unlimited.sql'
\ir migrations/0165_fenix_stock_unlimited.sql
\echo 'Applying 0166_shalom_transit_whatsapp.sql'
\ir migrations/0166_shalom_transit_whatsapp.sql
\echo 'Applying 0167_transit_ticket_on_reply.sql'
\ir migrations/0167_transit_ticket_on_reply.sql
\echo 'Applying 0168_flowcl_link_settings.sql'
\ir migrations/0168_flowcl_link_settings.sql
\echo 'Applying 0169_aliclik_tariff_probes_sin_inventar_cobertura.sql'
\ir migrations/0169_aliclik_tariff_probes_sin_inventar_cobertura.sql
\echo 'Applying 0170_shalom_arrival_notice.sql'
\ir migrations/0170_shalom_arrival_notice.sql
\echo 'Applying 0171_voucher_intake_switch.sql'
\ir migrations/0171_voucher_intake_switch.sql
\echo 'Applying 0172_collection_alerts.sql'
\ir migrations/0172_collection_alerts.sql
\echo 'Applying 0173_pickup_key_autosend.sql'
\ir migrations/0173_pickup_key_autosend.sql
\echo 'Applying 0174_olva_tracking.sql'
\ir migrations/0174_olva_tracking.sql
\echo 'Applying 0175_olva_notices.sql'
\ir migrations/0175_olva_notices.sql
\echo 'Applying 0176_liquidaciones2_hojas.sql'
\ir migrations/0176_liquidaciones2_hojas.sql
\echo 'Applying 0177_sheet_status_effect_sin_salida.sql'
\ir migrations/0177_sheet_status_effect_sin_salida.sql
\echo 'Applying 0178_sheet_observation_reason_pago.sql'
\ir migrations/0178_sheet_observation_reason_pago.sql
\echo 'Applying 0179_sheets_rider_rls.sql'
\ir migrations/0179_sheets_rider_rls.sql
\echo 'Applying 0180_stop_written_status.sql'
\ir migrations/0180_stop_written_status.sql
\echo 'Applying 0181_master_backfill_log.sql'
\ir migrations/0181_master_backfill_log.sql
\echo 'Applying 0182_manifest_item_not_picked.sql'
\ir migrations/0182_manifest_item_not_picked.sql
\echo 'Applying 0183_provider_rider_pickup_check.sql'
\ir migrations/0183_provider_rider_pickup_check.sql
\echo 'Applying 0184_gf_one_load_per_day.sql'
\ir migrations/0184_gf_one_load_per_day.sql
\echo 'Applying 0185_provider_rider_pickup_mode.sql'
\ir migrations/0185_provider_rider_pickup_mode.sql
\echo 'Applying 0186_order_master_rider_select.sql'
\ir migrations/0186_order_master_rider_select.sql
\echo 'Applying 0187_gf_readd_declined_item.sql'
\ir migrations/0187_gf_readd_declined_item.sql
\echo 'Applying 0188_gf_return_to_office.sql'
\ir migrations/0188_gf_return_to_office.sql
\echo 'Applying 0189_gf_return_rejected.sql'
\ir migrations/0189_gf_return_rejected.sql
\echo 'Applying 0190_voice_calls.sql'
\ir migrations/0190_voice_calls.sql
\echo 'Applying 0191_tanders_human_ruling_backfill.sql'
\ir migrations/0191_tanders_human_ruling_backfill.sql
\echo 'Applying 0192_gf_stop_retry_same_shipment.sql'
\ir migrations/0192_gf_stop_retry_same_shipment.sql
\echo 'Applying 0193_delivered_thanks.sql'
\ir migrations/0193_delivered_thanks.sql
\echo 'Applying 0194_shalom_notice_caps.sql'
\ir migrations/0194_shalom_notice_caps.sql
\echo 'Applying 0195_delivered_thanks_pace.sql'
\ir migrations/0195_delivered_thanks_pace.sql
\echo 'Applying 0196_gf_parallel_box.sql'
\ir migrations/0196_gf_parallel_box.sql
\echo 'Applying 0197_rejection_photo_exemption.sql'
\ir migrations/0197_rejection_photo_exemption.sql
\echo 'Applying 0198_flow_collection_account.sql'
\ir migrations/0198_flow_collection_account.sql
\echo 'Applying 0199_gf_dispatch_programs.sql'
\ir migrations/0199_gf_dispatch_programs.sql
\echo 'Applying 0200_gf_orphan_scheduled_requests.sql'
\ir migrations/0200_gf_orphan_scheduled_requests.sql
\echo 'Applying 0201_swayp_inventory_sync_runs.sql'
\ir migrations/0201_swayp_inventory_sync_runs.sql
\echo 'Applying 0202_swayp_inventory_sessions.sql'
\ir migrations/0202_swayp_inventory_sessions.sql
\echo 'Applying 0203_drop_swayp_inventory_sessions.sql'
\ir migrations/0203_drop_swayp_inventory_sessions.sql
\echo 'Applying 0204_master_lectura_liviana.sql'
\ir migrations/0204_master_lectura_liviana.sql
\echo 'Applying 0205_peru_districts_departments.sql'
\ir migrations/0205_peru_districts_departments.sql
\echo 'Applying 0206_gf_return_rejected_reprograms.sql'
\ir migrations/0206_gf_return_rejected_reprograms.sql
\echo 'Applying 0207_lead_cart_count_48h.sql'
\ir migrations/0207_lead_cart_count_48h.sql
\echo 'Applying 0208_leads_search_trigram.sql'
\ir migrations/0208_leads_search_trigram.sql
\echo 'Applying 0209_swayp_auto_dispatch.sql'
\ir migrations/0209_swayp_auto_dispatch.sql
\echo 'Applying 0210_swayp_auto_no_history_pilot.sql'
\ir migrations/0210_swayp_auto_no_history_pilot.sql
\echo 'Applying 0211_swayp_pilot_amount_500.sql'
\ir migrations/0211_swayp_pilot_amount_500.sql
\echo 'Applying 0212_rollups_rango_indexable.sql'
\ir migrations/0212_rollups_rango_indexable.sql
\echo 'Applying 0213_rollups_solo_service_role.sql'
\ir migrations/0213_rollups_solo_service_role.sql
\echo 'Applying 0214_auto_order_trials.sql'
\ir migrations/0214_auto_order_trials.sql
\echo 'Applying 0215_urpi_programming.sql'
\ir migrations/0215_urpi_programming.sql
\echo 'Applying 0216_urpi_auto_sync.sql'
\ir migrations/0216_urpi_auto_sync.sql
\echo 'Applying 0217_aliclik_sweep_reanudable.sql'
\ir migrations/0217_aliclik_sweep_reanudable.sql
\echo 'Applying 0218_olva_portal_cotejo.sql'
\ir migrations/0218_olva_portal_cotejo.sql
\echo 'Applying 0219_swayp_claim_salida_por_definir.sql'
\ir migrations/0219_swayp_claim_salida_por_definir.sql
\echo 'Applying 0220_swayp_pilot_14_dias_0_a_2_intentos.sql'
\ir migrations/0220_swayp_pilot_14_dias_0_a_2_intentos.sql
\echo 'Applying 0221_swayp_pilot_cupo_hasta_general.sql'
\ir migrations/0221_swayp_pilot_cupo_hasta_general.sql
\echo 'Applying 0222_rider_pay_notebook_photo_exemption.sql'
\ir migrations/0222_rider_pay_notebook_photo_exemption.sql
\echo 'Applying 0223_olva_email_labels.sql'
\ir migrations/0223_olva_email_labels.sql
\echo 'Applying 0224_yape_statement.sql'
\ir migrations/0224_yape_statement.sql
\echo 'Applying 0225_lead_prior_order_coverage.sql'
\ir migrations/0225_lead_prior_order_coverage.sql
\echo 'Applying 0226_repeated_voucher_alert.sql'
\ir migrations/0226_repeated_voucher_alert.sql
\echo 'Applying 0227_olva_email_label_outcome.sql'
\ir migrations/0227_olva_email_label_outcome.sql
\echo 'Applying 0228_lead_shopify_location.sql'
\ir migrations/0228_lead_shopify_location.sql
\echo 'Applying 0229_urpi_report.sql'
\ir migrations/0229_urpi_report.sql
\echo 'Applying 0230_gf_office_reclaim.sql'
\ir migrations/0230_gf_office_reclaim.sql
\echo 'Applying 0231_swayp_pilot_solo_con_visita.sql'
\ir migrations/0231_swayp_pilot_solo_con_visita.sql
\echo 'Applying 0232_olva_email_label_index.sql'
\ir migrations/0232_olva_email_label_index.sql
\echo 'Applying 0233_cart_seq_image_test.sql'
\ir migrations/0233_cart_seq_image_test.sql
\echo 'Applying 0234_gf_notebook_carry_over.sql'
\ir migrations/0234_gf_notebook_carry_over.sql
\echo 'Applying 0235_order_master_swayp_availability.sql'
\ir migrations/0235_order_master_swayp_availability.sql
\echo 'Applying 0236_aliclik_delivery_by_order_age.sql'
\ir migrations/0236_aliclik_delivery_by_order_age.sql
\echo 'Applying 0237_swayp_auto_metrics_estado_swayp.sql'
\ir migrations/0237_swayp_auto_metrics_estado_swayp.sql
\echo 'Applying 0238_auto_order_ab.sql'
\ir migrations/0238_auto_order_ab.sql
\echo 'Applying 0239_swayp_link_emission_on_fill.sql'
\ir migrations/0239_swayp_link_emission_on_fill.sql
\echo 'Applying 0240_order_master_stale_sin_tope.sql'
\ir migrations/0240_order_master_stale_sin_tope.sql
\echo 'Applying 0241_order_master_stale_cerrada.sql'
\ir migrations/0241_order_master_stale_cerrada.sql
\echo 'Applying 0242_pickup_reminder.sql'
\ir migrations/0242_pickup_reminder.sql
\echo 'Applying 0243_telnyx_webrtc_credentials.sql'
\ir migrations/0243_telnyx_webrtc_credentials.sql
\echo 'Applying 0244_gf_same_day_cutoff_noon.sql'
\ir migrations/0244_gf_same_day_cutoff_noon.sql
\echo 'Applying 0245_advisor_schedules.sql'
\ir migrations/0245_advisor_schedules.sql
\echo 'Applying 0246_district_aliases_sin_de.sql'
\ir migrations/0246_district_aliases_sin_de.sql
\echo 'Applying 0247_voice_lead_calls.sql'
\ir migrations/0247_voice_lead_calls.sql
\echo 'Applying 0248_gf_replace_output.sql'
\ir migrations/0248_gf_replace_output.sql
\echo 'Applying 0249_shopify_client_app.sql'
\ir migrations/0249_shopify_client_app.sql
\echo 'Applying 0250_membership_roles.sql'
\ir migrations/0250_membership_roles.sql
\echo 'Applying 0251_lima_repro.sql'
\ir migrations/0251_lima_repro.sql
\echo 'Applying 0252_ltv_cohorts.sql'
\ir migrations/0252_ltv_cohorts.sql
\echo 'Applying 0253_swayp_pc_auto.sql'
\ir migrations/0253_swayp_pc_auto.sql
\echo 'Applying 0254_swayp_actividad_backfill.sql'
\ir migrations/0254_swayp_actividad_backfill.sql
\echo 'Applying 0255_restock_reminders.sql'
\ir migrations/0255_restock_reminders.sql
\echo 'Applying 0256_lima_open_counts.sql'
\ir migrations/0256_lima_open_counts.sql
\echo 'Applying 0257_invoices.sql'
\ir migrations/0257_invoices.sql
\echo 'Applying 0258_restock_reply_sweep.sql'
\ir migrations/0258_restock_reply_sweep.sql
\echo 'Applying 0259_canal_de_cierre.sql'
\ir migrations/0259_canal_de_cierre.sql
\echo 'Applying 0260_invoices_hardening.sql'
\ir migrations/0260_invoices_hardening.sql
\echo 'Applying 0261_invoices_manual.sql'
\ir migrations/0261_invoices_manual.sql
\echo 'Applying 0262_invoices_claim_coverage.sql'
\ir migrations/0262_invoices_claim_coverage.sql
\echo 'Applying 0263_lead_insights_rollup_sin_llamar.sql'
\ir migrations/0263_lead_insights_rollup_sin_llamar.sql
\echo 'Applying 0264_order_master_sales_channel.sql'
\ir migrations/0264_order_master_sales_channel.sql
\echo 'Applying 0265_order_master_stale_urpi.sql'
\ir migrations/0265_order_master_stale_urpi.sql
\echo 'Applying 0266_order_master_dispatched_with.sql'
\ir migrations/0266_order_master_dispatched_with.sql
\echo 'Applying 0267_order_master_dispatch_scheduled_on.sql'
\ir migrations/0267_order_master_dispatch_scheduled_on.sql
\echo 'Applying 0268_ventas_por_origen.sql'
\ir migrations/0268_ventas_por_origen.sql
\echo 'Applying 0269_invoices_backfill.sql'
\ir migrations/0269_invoices_backfill.sql
\echo 'Applying 0270_cuaderno_s01_fill.sql'
\ir migrations/0270_cuaderno_s01_fill.sql
\echo 'Applying 0271_shopify_app_propia.sql'
\ir migrations/0271_shopify_app_propia.sql
\echo 'Applying 0272_urpi_salida_fecha.sql'
\ir migrations/0272_urpi_salida_fecha.sql
\echo 'Applying 0273_shopify_history.sql'
\ir migrations/0273_shopify_history.sql
\echo 'Applying 0274_woocommerce_base.sql'
\ir migrations/0274_woocommerce_base.sql
\echo 'Applying 0275_invoice_snapshots.sql'
\ir migrations/0275_invoice_snapshots.sql
\echo 'Applying 0276_shopify_history_imports.sql'
\ir migrations/0276_shopify_history_imports.sql
\echo 'Applying 0277_bot_orders.sql'
\ir migrations/0277_bot_orders.sql
\echo 'Applying 0278_shopify_history_more.sql'
\ir migrations/0278_shopify_history_more.sql
\echo 'Applying 0279_shipments_lima_province_fix.sql'
\ir migrations/0279_shipments_lima_province_fix.sql
\echo 'Applying 0280_leads_order_id_idx.sql'
\ir migrations/0280_leads_order_id_idx.sql
\echo 'Applying 0281_olva_paid_arrival_notice.sql'
\ir migrations/0281_olva_paid_arrival_notice.sql
\echo 'Applying 0282_swayp_unknown_guides.sql'
\ir migrations/0282_swayp_unknown_guides.sql
\echo 'Applying 0283_lima_repro_aliclik.sql'
\ir migrations/0283_lima_repro_aliclik.sql
\echo 'Applying 0284_gf_cancel_pre_dispatch_output.sql'
\ir migrations/0284_gf_cancel_pre_dispatch_output.sql
\echo 'Applying 0285_woo_sale_pending_return.sql'
\ir migrations/0285_woo_sale_pending_return.sql
\echo 'Applying 0286_woo_sale_after_gf_office_return.sql'
\ir migrations/0286_woo_sale_after_gf_office_return.sql
\echo 'Applying 0287_validated_payment_positive_amount.sql'
\ir migrations/0287_validated_payment_positive_amount.sql
\echo 'Applying 0288_lima_attention_all_pending.sql'
\ir migrations/0288_lima_attention_all_pending.sql
\echo 'Applying 0289_lead_call_queue_retries.sql'
\ir migrations/0289_lead_call_queue_retries.sql
\echo 'Applying 0290_agency_unpaid_cohort.sql'
\ir migrations/0290_agency_unpaid_cohort.sql
\echo 'Applying 0291_lead_retry_recent_signal.sql'
\ir migrations/0291_lead_retry_recent_signal.sql
\echo 'Applying 0292_gf_notebook_missing_reports.sql'
\ir migrations/0292_gf_notebook_missing_reports.sql
\echo 'Applying 0293_invoices_claim_rounding.sql'
\ir migrations/0293_invoices_claim_rounding.sql
\echo 'Applying 0294_conversion_fuente_web.sql'
\ir migrations/0294_conversion_fuente_web.sql
\echo 'Applying 0295_team_lead_blocks.sql'
\ir migrations/0295_team_lead_blocks.sql
\echo 'Applying 0296_invoices_claim_agency_shipping.sql'
\ir migrations/0296_invoices_claim_agency_shipping.sql
\echo 'Applying 0297_chatby_autoconfirm.sql'
\ir migrations/0297_chatby_autoconfirm.sql
\echo 'Applying 0298_invoices_claim_agency_one_payment.sql'
\ir migrations/0298_invoices_claim_agency_one_payment.sql
\echo 'Applying 0299_lead_routing_admin_advisors.sql'
\ir migrations/0299_lead_routing_admin_advisors.sql
\echo 'Applying 0300_order_master_product_titles.sql'
\ir migrations/0300_order_master_product_titles.sql
\echo 'Applying 0301_order_geocodes.sql'
\ir migrations/0301_order_geocodes.sql
\echo 'Applying 0302_urpi_link_programacion.sql'
\ir migrations/0302_urpi_link_programacion.sql
\echo 'Applying 0303_aliclik_intent_release.sql'
\ir migrations/0303_aliclik_intent_release.sql
\echo 'Applying 0304_aliclik_report_detail.sql'
\ir migrations/0304_aliclik_report_detail.sql
\echo 'Applying 0305_urpi_take_gf_output.sql'
\ir migrations/0305_urpi_take_gf_output.sql
\echo 'Applying 0306_automations_panel.sql'
\ir migrations/0306_automations_panel.sql
\echo 'Applying 0307_return_manifests.sql'
\ir migrations/0307_return_manifests.sql
\echo 'Applying 0308_lima_retry_geocode.sql'
\ir migrations/0308_lima_retry_geocode.sql
\echo 'Applying 0309_prepay_list.sql'
\ir migrations/0309_prepay_list.sql
\echo 'Applying 0310_anura_click2dial.sql'
\ir migrations/0310_anura_click2dial.sql
\echo 'Applying 0311_anura_kapta_phone.sql'
\ir migrations/0311_anura_kapta_phone.sql
\echo 'Applying 0312_lead_routing_scope_perf.sql'
\ir migrations/0312_lead_routing_scope_perf.sql
\echo 'Applying 0313_anura_line_pool.sql'
\ir migrations/0313_anura_line_pool.sql
\echo 'Applying 0314_agent_tokens.sql'
\ir migrations/0314_agent_tokens.sql
\echo 'Applying 0315_store_policies.sql'
\ir migrations/0315_store_policies.sql
\echo 'Applying 0316_chatby_approx_location.sql'
\ir migrations/0316_chatby_approx_location.sql
\echo 'Applying 0317_history_guide_auto.sql'
\ir migrations/0317_history_guide_auto.sql
\echo 'Applying 0318_chatby_auto_ask.sql'
\ir migrations/0318_chatby_auto_ask.sql
\echo 'Applying 0319_agent_oauth.sql'
\ir migrations/0319_agent_oauth.sql
\echo 'Applying 0321_shalom_checked_at.sql'
\ir migrations/0321_shalom_checked_at.sql
\echo 'Applying 0322_lead_appointment_release.sql'
\ir migrations/0322_lead_appointment_release.sql
\echo 'Applying 0323_agent_actions.sql'
\ir migrations/0323_agent_actions.sql
\echo 'Applying 0324_lima_retry_chatby_ask.sql'
\ir migrations/0324_lima_retry_chatby_ask.sql
\echo 'Applying 0325_order_geocodes_google_said.sql'
\ir migrations/0325_order_geocodes_google_said.sql
\echo 'Applying 0326_pago_solo_online.sql'
\ir migrations/0326_pago_solo_online.sql
\echo 'Applying 0327_order_master_lima_provinces_agencia.sql'
\ir migrations/0327_order_master_lima_provinces_agencia.sql
\echo 'Applying 0328_pago_online_recibio_cualquiera.sql'
\ir migrations/0328_pago_online_recibio_cualquiera.sql
\echo 'Applying 0329_lista_negra_requisito.sql'
\ir migrations/0329_lista_negra_requisito.sql
\echo 'Applying 0330_lead_product_attribution.sql'
\ir migrations/0330_lead_product_attribution.sql
\echo 'Applying 0331_lead_product_alias_review.sql'
\ir migrations/0331_lead_product_alias_review.sql
\echo 'Applying 0332_manual_lead_take.sql'
\ir migrations/0332_manual_lead_take.sql
\echo 'Applying 0333_operations_productivity.sql'
\ir migrations/0333_operations_productivity.sql
\echo 'Applying 0334_lista_negra_rechazo.sql'
\ir migrations/0334_lista_negra_rechazo.sql
\echo 'Applying 0335_lead_store_distribution.sql'
\ir migrations/0335_lead_store_distribution.sql
\echo 'Applying 0336_agency_payment_reconciliation.sql'
\ir migrations/0336_agency_payment_reconciliation.sql
\echo 'Applying 0337_gf_replaced_by_aliclik.sql'
\ir migrations/0337_gf_replaced_by_aliclik.sql
\echo 'Applying 0338_lead_daily_list.sql'
\ir migrations/0338_lead_daily_list.sql
\echo 'Applying 0339_repro_box_con_courier.sql'
\ir migrations/0339_repro_box_con_courier.sql
\echo 'Applying 0340_compras_importaciones.sql'
\ir migrations/0340_compras_importaciones.sql
\echo 'Applying 0341_compras_proveedores.sql'
\ir migrations/0341_compras_proveedores.sql
\echo 'Applying 0342_compras_monedas_igv.sql'
\ir migrations/0342_compras_monedas_igv.sql
\echo 'Applying 0343_compras_locales_entregas.sql'
\ir migrations/0343_compras_locales_entregas.sql
\echo 'Applying 0344_gf_courier_api.sql'
\ir migrations/0344_gf_courier_api.sql
\echo 'Applying 0345_gf_auto_guide.sql'
\ir migrations/0345_gf_auto_guide.sql
\echo 'Applying 0346_gf_requests_lock_en_curso.sql'
\ir migrations/0346_gf_requests_lock_en_curso.sql
\echo 'Applying 0347_lima_repro_gf_courier.sql'
\ir migrations/0347_lima_repro_gf_courier.sql
\echo 'Applying 0348_dispatch_courier.sql'
\ir migrations/0348_dispatch_courier.sql
\echo 'Applying 0349_lima_courier_auto.sql'
\ir migrations/0349_lima_courier_auto.sql
\echo 'Applying 0350_gf_replaced_by_aliclik_any_coverage.sql'
\ir migrations/0350_gf_replaced_by_aliclik_any_coverage.sql
\echo 'Applying 0351_lead_appointment_return_hold.sql'
\ir migrations/0351_lead_appointment_return_hold.sql
\echo 'Applying 0352_repro_box_con_courier.sql'
\ir migrations/0352_repro_box_con_courier.sql
\echo 'Applying 0353_lima_rider_district_share.sql'
\ir migrations/0353_lima_rider_district_share.sql
\echo 'Applying 0354_social_inbox.sql'
\ir migrations/0354_social_inbox.sql
\echo 'Applying 0355_resend_marketing.sql'
\ir migrations/0355_resend_marketing.sql
\echo 'Applying 0356_aliclik_followup_no_touch.sql'
\ir migrations/0356_aliclik_followup_no_touch.sql
\echo 'Applying 0357_resend_9_meses.sql'
\ir migrations/0357_resend_9_meses.sql
\echo 'Applying 0358_social_hidden.sql'
\ir migrations/0358_social_hidden.sql
\echo 'Applying 0359_lead_appointment_reassign.sql'
\ir migrations/0359_lead_appointment_reassign.sql
\echo 'Applying 0360_order_master_web_advance.sql'
\ir migrations/0360_order_master_web_advance.sql
\echo 'Applying 0361_anura_lead_calls.sql'
\ir migrations/0361_anura_lead_calls.sql
\echo 'Applying 0362_leads_scan_relief.sql'
\ir migrations/0362_leads_scan_relief.sql
\echo 'Applying 0363_consolidado_meta_spend.sql'
\ir migrations/0363_consolidado_meta_spend.sql
\echo 'Applying 0364_lima_delivery_facts.sql'
\ir migrations/0364_lima_delivery_facts.sql
\echo 'Applying 0365_lima_delivery_lists.sql'
\ir migrations/0365_lima_delivery_lists.sql
\echo 'Applying 0366_lead_catalog_snapshots.sql'
\ir migrations/0366_lead_catalog_snapshots.sql
\echo 'Applying 0367_email_arrival_orders.sql'
\ir migrations/0367_email_arrival_orders.sql
\echo 'Applying 0368_conversion_fuente_email.sql'
\ir migrations/0368_conversion_fuente_email.sql
\echo 'Applying 0369_lead_queue_silence.sql'
\ir migrations/0369_lead_queue_silence.sql
\echo 'Applying 0370_meta_campaign_products.sql'
\ir migrations/0370_meta_campaign_products.sql
\echo 'Applying 0371_social_reply_moderation.sql'
\ir migrations/0371_social_reply_moderation.sql
\echo 'Applying 0372_lead_callbacks.sql'
\ir migrations/0372_lead_callbacks.sql
\echo 'Applying 0373_lima_repro_team.sql'
\ir migrations/0373_lima_repro_team.sql
\echo 'Applying 0374_lima_retry_gf_courier_variant.sql'
\ir migrations/0374_lima_retry_gf_courier_variant.sql
\echo 'Applying 0375_lima_retry_autoecom_gf_variant.sql'
\ir migrations/0375_lima_retry_autoecom_gf_variant.sql
\echo 'Applying 0376_lima_retry_pedido_caido_variant.sql'
\ir migrations/0376_lima_retry_pedido_caido_variant.sql
\echo 'Applying 0377_agent_location_requests.sql'
\ir migrations/0377_agent_location_requests.sql
\echo 'Applying 0378_agent_guardar_ubicacion.sql'
\ir migrations/0378_agent_guardar_ubicacion.sql
\echo 'Applying 0379_lead_reassign_reply_hold.sql'
\ir migrations/0379_lead_reassign_reply_hold.sql
\echo 'Applying 0380_lima_repro_record_from_step.sql'
\ir migrations/0380_lima_repro_record_from_step.sql
\echo 'Applying 0381_order_departures_courier_route.sql'
\ir migrations/0381_order_departures_courier_route.sql
\echo 'Applying 0382_meta_publish_jobs.sql'
\ir migrations/0382_meta_publish_jobs.sql
\echo 'Applying 0383_swayp_emission_rejected.sql'
\ir migrations/0383_swayp_emission_rejected.sql
\echo 'Applying 0384_dashboard_conversation_summary.sql'
\ir migrations/0384_dashboard_conversation_summary.sql
\echo 'Applying 0385_dashboard_conversation_summary_join.sql'
\ir migrations/0385_dashboard_conversation_summary_join.sql
\echo 'Applying 0386_lead_queue_alive_inline.sql'
\ir migrations/0386_lead_queue_alive_inline.sql
\echo 'Applying 0387_lead_queue_cart_alive_private.sql'
\ir migrations/0387_lead_queue_cart_alive_private.sql
\echo 'Applying 0388_lima_repro_record_operar.sql'
\ir migrations/0388_lima_repro_record_operar.sql
\echo 'Applying 0389_lista_negra_todo_rechazo.sql'
\ir migrations/0389_lista_negra_todo_rechazo.sql
\echo 'Applying 0390_swayp_unknown_city.sql'
\ir migrations/0390_swayp_unknown_city.sql
\echo 'Applying 0391_agent_presupuesto_meta.sql'
\ir migrations/0391_agent_presupuesto_meta.sql
\echo 'Applying 0392_email_flows.sql'
\ir migrations/0392_email_flows.sql
\echo 'Applying 0393_email_flows_late.sql'
\ir migrations/0393_email_flows_late.sql
\echo 'Applying 0394_meta_publish_lotes.sql'
\ir migrations/0394_meta_publish_lotes.sql
\echo 'Applying 0395_agent_anuncios_publicar.sql'
\ir migrations/0395_agent_anuncios_publicar.sql
\echo 'Applying 0396_agent_anuncios_operar.sql'
\ir migrations/0396_agent_anuncios_operar.sql
\echo 'Applying 0397_meta_publish_cancelar.sql'
\ir migrations/0397_meta_publish_cancelar.sql
\echo 'Applying 0398_shalom_unregistered_guides.sql'
\ir migrations/0398_shalom_unregistered_guides.sql
\echo 'Applying 0399_lead_search.sql'
\ir migrations/0399_lead_search.sql
\echo 'Applying 0400_lead_routing_scope_once.sql'
\ir migrations/0400_lead_routing_scope_once.sql
\echo 'Applying 0401_orders_phone_tail_idx.sql'
\ir migrations/0401_orders_phone_tail_idx.sql
\echo 'Applying 0402_close_open_functions.sql'
\ir migrations/0402_close_open_functions.sql
\echo 'Applying 0403_db_watch.sql'
\ir migrations/0403_db_watch.sql
\echo 'Applying 0404_order_attribution.sql'
\ir migrations/0404_order_attribution.sql
\echo 'Applying 0405_order_attribution_backfill.sql'
\ir migrations/0405_order_attribution_backfill.sql
\echo 'Done.'
