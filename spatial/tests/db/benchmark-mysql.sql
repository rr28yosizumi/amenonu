CREATE TABLE amenonu_million LIKE amenonu_points;
CREATE TABLE amenonu_digits (i int);
INSERT INTO amenonu_digits VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9);
INSERT INTO amenonu_million SELECT i,ST_GeomFromText(CONCAT('POINT(',139.7+MOD(i,1000)*0.0001,' ',35.6+(i DIV 1000)*0.0001,')'),4326,'axis-order=long-lat'), MOD(i,10),1735689600000 FROM (SELECT a.i+10*b.i+100*c.i+1000*d.i+10000*e.i+100000*f.i AS i FROM amenonu_digits a,amenonu_digits b,amenonu_digits c,amenonu_digits d,amenonu_digits e,amenonu_digits f) t;
ANALYZE TABLE amenonu_million;
EXPLAIN SELECT id FROM amenonu_million WHERE MBRIntersects(geom,ST_GeomFromText('LINESTRING(139.74 35.64,139.741 35.641)',4326,'axis-order=long-lat')) ORDER BY id;
