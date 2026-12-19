-- Starting data: offices, sites, and the 15 starting pages.
-- Run after schema.sql.
USE content_checker;

INSERT INTO office (office_id, name, contact_email) VALUES
  (1, 'NYU Wagner',                 NULL),
  (2, 'NYU College of Arts & Science', NULL),
  (3, 'NYU Silver School of Social Work', NULL),
  (4, 'NYU School of Law',          NULL),
  (5, 'NYU Office of the University Registrar (Bulletins)', NULL);

INSERT INTO site (site_id, name, base_url, default_office_id, page_cap) VALUES
  (1, 'NYU Wagner', 'https://wagner.nyu.edu',   1, 150),
  (2, 'NYU CAS',    'https://cas.nyu.edu',      2, 150),
  (3, 'NYU Silver', 'https://socialwork.nyu.edu',   3, 150),
  (4, 'NYU Law',    'https://www.law.nyu.edu',  4, 150),
  (5, 'NYU Bulletins', 'https://bulletins.nyu.edu', 5, 150);

INSERT INTO page (page_id, site_id, url, office_id, category, added_by) VALUES
  (1, 1, 'https://wagner.nyu.edu/portal/students/academics/undergraduate/bach-mast', 1, 'degree program', 'staff'),
  (2, 1, 'https://wagner.nyu.edu/education/undergraduate/bach-mast/cas', 1, 'degree program', 'staff'),
  (3, 1, 'https://wagner.nyu.edu/education/undergraduate/major', 1, 'degree program', 'staff'),
  (4, 1, 'https://wagner.nyu.edu/education/degrees/dual-degree-program/empa-msw', 1, 'dual degree', 'staff'),
  (5, 1, 'https://wagner.nyu.edu/education/degrees/dual-degree-program/mpamup-jd', 1, 'dual degree', 'staff'),
  (6, 2, 'https://cas.nyu.edu/bachmast.html', 2, 'degree program', 'staff'),
  (7, 2, 'https://cas.nyu.edu/academic-programs/majors-and-minors.html', 2, 'degree program', 'staff'),
  (8, 3, 'https://socialwork.nyu.edu/a-silver-education/degree-programs/msw.html', 3, 'dual degree', 'staff'),
  (9, 4, 'https://www.law.nyu.edu/jdadmissions/dualdegreeprograms', 4, 'dual degree', 'staff'),
  -- Official bulletin pages: the university's published requirements
  (10, 5, 'https://bulletins.nyu.edu/graduate/public-service/programs/public-nonprofit-management-policy-mpa/', 5, 'degree program', 'staff'),
  (11, 5, 'https://bulletins.nyu.edu/graduate/public-service/programs/executive-mpa/', 5, 'degree program', 'staff'),
  (12, 5, 'https://bulletins.nyu.edu/graduate/public-service/programs/urban-planning-mup/', 5, 'degree program', 'staff'),
  (13, 5, 'https://bulletins.nyu.edu/graduate/social-work/programs/social-work-msw/', 5, 'degree program', 'staff'),
  (14, 5, 'https://bulletins.nyu.edu/graduate/law/programs/law-jd/', 5, 'degree program', 'staff'),
  (15, 5, 'https://bulletins.nyu.edu/graduate/social-work/cost-attendance/tuition-fees/', 5, 'tuition', 'staff');
