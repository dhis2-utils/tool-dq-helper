/** @type {import('@dhis2/cli-app-scripts').D2Config} */
const config = {
    type: 'app',
    name: 'tool-dq-helper',
    title: 'Data Quality Configuration Tool',
    description:
        'Configures the DHIS2 metadata for data quality metrics: outliers, consistency, and completeness.',
    minDHIS2Version: '2.41',

    author: {
        name: 'HISP Centre - University of Oslo',
        email: 'dev@dhis2.org',
        url: 'https://dhis2.org',
    },

    entryPoints: {
        app: './src/App.tsx',
    },

    viteConfigExtensions: './viteConfigExtensions.mts',
}

module.exports = config
