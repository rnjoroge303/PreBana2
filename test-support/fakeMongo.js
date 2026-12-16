function clone(value){
    return structuredClone(value);
}

function getValue(document, key){
    return key.split(".").reduce((value, part) => value?.[part], document);
}

function matches(document, filter){
    return Object.entries(filter).every(([key, expected]) => {
        if (key === "$or"){
            return expected.some((condition) => matches(document, condition));
        }
        const actual = getValue(document, key);
        if (expected
            && typeof expected === "object"
            && !Array.isArray(expected)
            && Object.keys(expected).some((operator) => operator.startsWith("$"))){
            return Object.entries(expected).every(([operator, value]) => {
                if (operator === "$gt") return actual > value;
                if (operator === "$gte") return actual >= value;
                if (operator === "$lt") return actual < value;
                return false;
            });
        }
        return Array.isArray(actual) ? actual.includes(expected) : actual === expected;
    });
}

class FakeCollection{
    constructor(){
        this.documents = new Map();
        this.indexes = [];
    }

    async createIndex(keys, options = {}){
        this.indexes.push({ keys: clone(keys), options: clone(options) });
        return "fake-index";
    }

    find(filter = {}){
        let documents = [...this.documents.values()].filter((document) => matches(document, filter));
        const cursor = {
            sort(sortFields){
                const entries = Object.entries(sortFields);
                documents = documents.sort((left, right) => {
                    for (const [field, direction] of entries){
                        const leftValue = getValue(left, field);
                        const rightValue = getValue(right, field);
                        if (leftValue < rightValue) return -direction;
                        if (leftValue > rightValue) return direction;
                    }
                    return 0;
                });
                return cursor;
            },
            skip(count){
                documents = documents.slice(Math.max(0, count));
                return cursor;
            },
            limit(count){
                documents = documents.slice(0, count);
                return cursor;
            },
            async toArray(){
                return clone(documents);
            }
        };
        return cursor;
    }

    async findOne(filter){
        const document = [...this.documents.values()].find((entry) => matches(entry, filter));
        return document ? clone(document) : null;
    }

    async countDocuments(filter = {}){
        return [...this.documents.values()].filter((document) => matches(document, filter)).length;
    }

    async insertOne(document){
        const id = String(document._id);
        if (this.documents.has(id)){
            const error = new Error("Duplicate key");
            error.code = 11000;
            throw error;
        }
        this.documents.set(id, clone(document));
        return { insertedId: document._id };
    }

    async insertMany(documents){
        for (const document of documents){
            await this.insertOne(document);
        }
        return { insertedCount: documents.length };
    }

    async replaceOne(filter, replacement){
        const existing = [...this.documents.values()].find((document) => matches(document, filter));
        if (!existing){
            return { matchedCount: 0 };
        }
        this.documents.delete(String(existing._id));
        this.documents.set(String(replacement._id), clone(replacement));
        return { matchedCount: 1 };
    }

    async deleteOne(filter){
        const existing = [...this.documents.values()].find((document) => matches(document, filter));
        if (!existing){
            return { deletedCount: 0 };
        }
        this.documents.delete(String(existing._id));
        return { deletedCount: 1 };
    }

    async deleteMany(filter = {}){
        const entries = [...this.documents.entries()];
        for (const [id, document] of entries){
            if (matches(document, filter)){
                this.documents.delete(id);
            }
        }
        return { deletedCount: entries.length - this.documents.size };
    }

    async updateOne(filter, update, options = {}){
        let document = [...this.documents.values()].find((entry) => matches(entry, filter));
        const inserted = !document && options.upsert;
        if (!document && !inserted){
            return { matchedCount: 0, modifiedCount: 0 };
        }
        if (inserted){
            document = Object.fromEntries(
                Object.entries(filter).filter(([, value]) => typeof value !== "object")
            );
        }
        const updated = clone(document);
        if (inserted && update.$setOnInsert){
            Object.assign(updated, clone(update.$setOnInsert));
        }
        if (update.$set){
            Object.assign(updated, clone(update.$set));
        }
        if (update.$inc){
            for (const [key, increment] of Object.entries(update.$inc)){
                updated[key] = (updated[key] || 0) + increment;
            }
        }
        this.documents.set(String(updated._id), updated);
        return { matchedCount: inserted ? 0 : 1, modifiedCount: 1, upsertedCount: inserted ? 1 : 0 };
    }
}

function createFakeMongo(){
    const collections = new Map();
    const db = {
        collection(name){
            if (!collections.has(name)){
                collections.set(name, new FakeCollection());
            }
            return collections.get(name);
        }
    };
    const session = {
        async withTransaction(operation){
            return operation(session);
        },
        async endSession(){}
    };
    return {
        collections,
        getDb: async () => db,
        getMongoClient: () => ({ startSession: () => session }),
        async withMongoTransaction(operation){
            return operation(session);
        }
    };
}

module.exports = { createFakeMongo };
