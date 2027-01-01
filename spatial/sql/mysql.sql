CREATE TABLE atlas_datasets (
  dataset_id varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs PRIMARY KEY,
  grid_header json NOT NULL,
  source_revision varchar(255),
  created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE atlas_cells (
  dataset_id varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs NOT NULL,
  cell_id varchar(64) NOT NULL,
  cell_value double,
  geom GEOMETRY NOT NULL SRID 4326,
  PRIMARY KEY (dataset_id, cell_id),
  FOREIGN KEY (dataset_id) REFERENCES atlas_datasets(dataset_id),
  SPATIAL INDEX atlas_cells_geom (geom)
) ENGINE=InnoDB;
