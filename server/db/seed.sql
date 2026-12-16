-- Starter data so the Prices tab is not empty. Run once as the ADMIN user after schema.sql.
-- IMPORTANT: these prices are SAMPLES. Replace them with real prices using:  npm run set-price -- "Tomato" 42 "DA price report"
INSERT INTO LOCATION (LOC_BARANGAY, LOC_TOWN, LOC_PROVINCE) VALUES ('Poblacion', 'Sample Town', 'Sample Province');
INSERT INTO MARKET (MKT_NAME, MKT_TYPE, LOC_ID) VALUES ('Sample Public Market', 'Public market', LAST_INSERT_ID());
INSERT INTO CROP (CRP_NAME, CRP_CATEGORY, CRP_UNIT) VALUES
  ('Tomato','Vegetable','KG'), ('Eggplant','Vegetable','KG'), ('Cabbage','Vegetable','KG'), ('Corn','Grain','KG'), ('Palay','Grain','KG');
INSERT INTO MARKET_PRICE (PRC_PERKILO, PRC_DATE, PRC_SOURCE, CRP_ID, MKT_ID)
  SELECT p.price, CURDATE(), 'Sample', c.CRP_ID, (SELECT MIN(MKT_ID) FROM MARKET)
  FROM (SELECT 'Tomato' n, 42.00 price UNION ALL SELECT 'Eggplant', 55.00 UNION ALL SELECT 'Cabbage', 38.00 UNION ALL SELECT 'Corn', 24.00 UNION ALL SELECT 'Palay', 19.00) p
  JOIN CROP c ON c.CRP_NAME = p.n;
